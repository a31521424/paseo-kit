import { FAKE_HOST, home, temp } from "./temp-home";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { decodeUploadPiece, encodeUploadPiece } from "../shared/frames";
import { CHUNK_BYTES, UPLOAD_ALIGN_BYTES } from "../shared/rpc";
import { locate } from "../server/hosts";
import { createTransfers } from "../server/transfer";

const PIECE = UPLOAD_ALIGN_BYTES;
const records = path.join(home, ".cache", "paseo-media-studio", "uploads");

let transfers = createTransfers();
after(() => transfers.dispose());

/** What a daemon restart or plugin reload does to the module's state. */
async function restart(): Promise<void> {
  await transfers.dispose();
  transfers = createTransfers();
}

let folders = 0;
async function folder(): Promise<string> {
  const dir = path.join(temp, `folder ${++folders}`);
  await fs.mkdir(dir);
  return dir;
}

/** Sends one piece the way the RPC does: framed by the app, decoded on the daemon. */
function send(uploadId: string, data: Buffer, offset: number, length = PIECE) {
  return transfers.write(decodeUploadPiece(encodeUploadPiece(uploadId, offset, data.subarray(offset, offset + length))));
}

function offsetsOf(data: Buffer): number[] {
  return Array.from({ length: Math.ceil(data.length / PIECE) }, (_, index) => index * PIECE);
}

async function download(ref: string): Promise<Buffer> {
  const opened = await transfers.openDownload(await locate(ref));
  const parts: Uint8Array[] = [];
  for (let offset = 0; offset < opened.size; offset += CHUNK_BYTES) {
    const part = await transfers.readDownload({ transferId: opened.transferId, offset });
    assert.ok(part instanceof Uint8Array);
    parts.push(part);
  }
  transfers.closeDownload(opened.transferId);
  return Buffer.concat(parts);
}

test("pieces sent in parallel and out of order give the same file", async () => {
  const dir = await folder();
  const data = randomBytes(PIECE * 7 + 1234);
  const { uploadId, received, resumed } = await transfers.begin(await locate(dir), { name: "cut one.bin", size: data.length });
  assert.deepEqual([received, resumed], [[], false]);
  await Promise.all(offsetsOf(data).reverse().map((offset) => send(uploadId, data, offset)));
  const { path: target } = await transfers.finish({ uploadId });
  assert.equal(target, path.join(dir, "cut one.bin"));
  assert.ok((await fs.readFile(target)).equals(data));
  assert.deepEqual(await fs.readdir(dir), ["cut one.bin"]);
  assert.deepEqual(await fs.readdir(records), []);
});

test("an upload resumes after a restart with the ranges already written", async () => {
  const dir = await folder();
  const data = randomBytes(PIECE * 5 + 7);
  const file = { name: "resume.bin", size: data.length, lastModified: 1_700_000_000_000 };
  const first = await transfers.begin(await locate(dir), file);
  await send(first.uploadId, data, PIECE);
  await send(first.uploadId, data, PIECE * 2);
  await send(first.uploadId, data, PIECE * 5);
  await assert.rejects(transfers.finish({ uploadId: first.uploadId }), /incomplete/);
  await restart();

  const pending = await transfers.pending(dir);
  assert.deepEqual(pending.map(({ name, receivedBytes }) => ({ name, receivedBytes })), [{ name: "resume.bin", receivedBytes: PIECE * 2 + 7 }]);
  const again = await transfers.begin(await locate(dir), file);
  assert.equal(again.uploadId, first.uploadId);
  assert.equal(again.resumed, true);
  assert.deepEqual(again.received, [
    [PIECE, PIECE * 3],
    [PIECE * 5, PIECE * 5 + 7],
  ]);
  for (const offset of [0, PIECE * 3, PIECE * 4]) await send(again.uploadId, data, offset);
  const { path: target } = await transfers.finish({ uploadId: again.uploadId });
  assert.ok((await fs.readFile(target)).equals(data));
});

test("a piece sent after a restart reaches its upload without a new begin", async () => {
  const dir = await folder();
  const data = randomBytes(PIECE * 2);
  const { uploadId } = await transfers.begin(await locate(dir), { name: "late.bin", size: data.length });
  await send(uploadId, data, 0);
  await restart();
  assert.deepEqual(await send(uploadId, data, PIECE), { received: data.length });
  const { path: target } = await transfers.finish({ uploadId });
  assert.ok((await fs.readFile(target)).equals(data));
});

test("sending a piece twice counts it once", async () => {
  const dir = await folder();
  const data = randomBytes(PIECE + 10);
  const { uploadId } = await transfers.begin(await locate(dir), { name: "twice.bin", size: data.length });
  assert.deepEqual(await send(uploadId, data, 0), { received: PIECE });
  assert.deepEqual(await send(uploadId, data, 0), { received: PIECE });
  await transfers.abort(uploadId);
});

test("an existing file is kept, and an empty file uploads without pieces", async () => {
  const dir = await folder();
  await fs.writeFile(path.join(dir, "empty.bin"), "original");
  const { uploadId } = await transfers.begin(await locate(dir), { name: "empty.bin", size: 0 });
  const { path: target } = await transfers.finish({ uploadId });
  assert.notEqual(target, path.join(dir, "empty.bin"));
  assert.equal((await fs.stat(target)).size, 0);
  assert.equal(await fs.readFile(path.join(dir, "empty.bin"), "utf8"), "original");
});

test("aborting removes the part file and the record", async () => {
  const dir = await folder();
  const data = randomBytes(PIECE * 2);
  const { uploadId } = await transfers.begin(await locate(dir), { name: "gone.bin", size: data.length });
  await send(uploadId, data, 0);
  assert.equal((await fs.readdir(dir)).length, 1);
  await transfers.abort(uploadId);
  assert.deepEqual(await fs.readdir(dir), []);
  assert.deepEqual(await fs.readdir(records), []);
  await assert.rejects(send(uploadId, data, PIECE), /expired/);
});

test("bad upload IDs, offsets and sizes are rejected", async () => {
  const dir = await folder();
  const data = randomBytes(PIECE * 2);
  const { uploadId } = await transfers.begin(await locate(dir), { name: "bad.bin", size: data.length });
  const bytes = new Uint8Array(10);
  await assert.rejects(transfers.write({ uploadId: "0".repeat(24), offset: 0, bytes }), /expired/);
  await assert.rejects(transfers.write({ uploadId, offset: 1, bytes }), /multiples of 256 KB/);
  await assert.rejects(transfers.write({ uploadId, offset: data.length, bytes }), /past the end/);
  await assert.rejects(transfers.write({ uploadId, offset: 0, bytes: new Uint8Array(CHUNK_BYTES + 1) }), /too large/);
  await assert.rejects(transfers.finish({ uploadId }), /incomplete: 0 of/);
  await transfers.abort(uploadId);
});

test("a download returns the file byte for byte, in pieces", async () => {
  const dir = await folder();
  const file = path.join(dir, "big.bin");
  for (const size of [0, 1, CHUNK_BYTES, CHUNK_BYTES * 2 + 99]) {
    const data = randomBytes(size);
    await fs.writeFile(file, data);
    assert.ok((await download(file)).equals(data), `${size} bytes`);
  }
});

test("downloads reject unknown IDs, folders and files that shrank", async () => {
  const dir = await folder();
  const file = path.join(dir, "shrinks.bin");
  await fs.writeFile(file, randomBytes(5000));
  await assert.rejects(transfers.readDownload({ transferId: "nope", offset: 0 }), /expired/);
  await assert.rejects(transfers.openDownload(await locate(dir)));
  await assert.rejects(transfers.openDownload(await locate(path.join(dir, "missing.bin"))));
  const { transferId } = await transfers.openDownload(await locate(file));
  assert.equal((await transfers.readDownload({ transferId, offset: 5000 })).byteLength, 0);
  assert.equal((await transfers.readDownload({ transferId, offset: 9000 })).byteLength, 0);
  await fs.truncate(file, 100);
  await assert.rejects(transfers.readDownload({ transferId, offset: 0 }), /changed while/);
  transfers.closeDownload(transferId);
  await assert.rejects(transfers.readDownload({ transferId, offset: 0 }), /expired/);
});

test("an SSH host gets and returns the same bytes", { skip: process.platform === "win32" }, async () => {
  const dir = await folder();
  const data = randomBytes(CHUNK_BYTES + PIECE * 3 + 5);
  const { uploadId } = await transfers.begin(await locate(`${FAKE_HOST}:${dir}`), { name: "remote cut.bin", size: data.length });
  await Promise.all(offsetsOf(data).reverse().map((offset) => send(uploadId, data, offset)));
  const { path: target } = await transfers.finish({ uploadId });
  assert.equal(target, `${FAKE_HOST}:${path.join(dir, "remote cut.bin")}`);
  assert.ok((await fs.readFile(path.join(dir, "remote cut.bin"))).equals(data));
  assert.ok((await download(target)).equals(data));
});
