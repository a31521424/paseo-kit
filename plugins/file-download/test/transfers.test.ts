import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { createTransferStore } from "../server/transfers";
import { CHUNK_BYTES, MAX_FILE_BYTES, readRpc } from "../shared/download";

let dir: string;
const store = createTransferStore();

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "file-download-"));
});
after(async () => {
  store.dispose();
  await rm(dir, { recursive: true, force: true });
});

async function fixture(name: string, bytes: Uint8Array): Promise<string> {
  const file = path.join(dir, name);
  await writeFile(file, bytes);
  return file;
}

test("chunks are binary RPC values and add up to the file", async () => {
  const content = randomBytes(2 * CHUNK_BYTES + 12_345);
  const { transferId, name, size } = await store.open(await fixture("big.bin", content));
  assert.equal(name, "big.bin");
  assert.equal(size, content.length);
  const parts: Uint8Array[] = [];
  let offset = 0;
  while (offset < size) {
    const chunk = readRpc.output.parse(await store.read(transferId, offset));
    parts.push(chunk);
    offset += chunk.byteLength;
  }
  assert.deepEqual(parts.map((part) => part.byteLength), [CHUNK_BYTES, CHUNK_BYTES, 12_345]);
  assert.ok(Buffer.concat(parts).equals(content));
});

test("reading at or past the end returns no bytes", async () => {
  const { transferId } = await store.open(await fixture("small.txt", Buffer.from("hello")));
  assert.equal((await store.read(transferId, 5)).byteLength, 0);
  assert.equal((await store.read(transferId, 500)).byteLength, 0);
});

test("a file that shrinks during the download fails instead of returning padding", async () => {
  const file = await fixture("shrinks.bin", randomBytes(1000));
  const { transferId } = await store.open(file);
  await truncate(file, 10);
  await assert.rejects(store.read(transferId, 0), /changed while/);
});

test("a closed or unknown transfer cannot be read", async () => {
  const { transferId } = await store.open(await fixture("closed.txt", Buffer.from("x")));
  store.close(transferId);
  await assert.rejects(store.read(transferId, 0), /expired/);
  await assert.rejects(store.read("nope", 0), /expired/);
});

test("only existing regular files up to the size limit open", async () => {
  await assert.rejects(store.open("relative.txt"), /Not an absolute path/);
  await assert.rejects(store.open(path.join(dir, "missing")), /not found/);
  await assert.rejects(store.open(dir), /Not a regular file/);
  const huge = await fixture("huge.bin", Buffer.alloc(0));
  await truncate(huge, MAX_FILE_BYTES + 1); // sparse, takes no disk space
  await assert.rejects(store.open(huge), /larger than 1 GB/);
});
