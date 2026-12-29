import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeStreamPiece, decodeUploadPiece, encodeStreamPiece, encodeUploadPiece } from "../shared/frames";

const ID = "00ff10a2b3c4d5e6f7089abc";

/** The same bytes as a view into the middle of a larger buffer, as Node and the wire hand them over. */
function embedded(bytes: Uint8Array): Uint8Array {
  const pool = new Uint8Array(bytes.byteLength + 40).fill(0xee);
  pool.set(bytes, 13);
  return pool.subarray(13, 13 + bytes.byteLength);
}

test("an upload piece survives the round trip", () => {
  const bytes = Uint8Array.from({ length: 300 }, (_, index) => index % 256);
  assert.deepEqual(decodeUploadPiece(encodeUploadPiece(ID, 256 * 1024, bytes)), { uploadId: ID, offset: 256 * 1024, bytes });
});

test("an upload piece can be empty", () => {
  const piece = decodeUploadPiece(encodeUploadPiece(ID, 0, new Uint8Array(0)));
  assert.equal(piece.bytes.byteLength, 0);
  assert.equal(piece.offset, 0);
});

test("upload offsets beyond 4 GB stay exact", () => {
  for (const offset of [2 ** 32 - 1, 2 ** 32, 2 ** 32 + 1, 7 * 2 ** 40 + 12345, Number.MAX_SAFE_INTEGER]) {
    assert.equal(decodeUploadPiece(encodeUploadPiece(ID, offset, new Uint8Array([1]))).offset, offset);
  }
});

test("views into a larger buffer keep to their own bytes", () => {
  const bytes = new Uint8Array([9, 8, 7]);
  const piece = decodeUploadPiece(embedded(encodeUploadPiece(ID, 2 ** 33, embedded(bytes))));
  assert.deepEqual([...piece.bytes], [9, 8, 7]);
  assert.equal(piece.uploadId, ID);
  assert.equal(piece.offset, 2 ** 33);

  const stream = decodeStreamPiece(embedded(encodeStreamPiece([embedded(bytes), Buffer.from("ab")], true)));
  assert.deepEqual([...stream.bytes], [9, 8, 7, 97, 98]);
  assert.equal(stream.done, true);
});

test("decoding does not copy the payload", () => {
  const upload = encodeUploadPiece(ID, 0, new Uint8Array(8));
  assert.equal(decodeUploadPiece(upload).bytes.buffer, upload.buffer);
  const stream = encodeStreamPiece([new Uint8Array(8)], false);
  assert.equal(decodeStreamPiece(stream).bytes.buffer, stream.buffer);
});

test("malformed upload pieces are rejected", () => {
  for (const id of ["", "abc", ID.toUpperCase(), `${ID}00`, "../../../../etc/passwd00"]) {
    assert.throws(() => encodeUploadPiece(id, 0, new Uint8Array(1)), /Invalid upload ID/);
  }
  for (const offset of [-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53]) {
    assert.throws(() => encodeUploadPiece(ID, offset, new Uint8Array(1)), /Invalid upload offset/);
  }
  const frame = encodeUploadPiece(ID, 0, new Uint8Array(0));
  assert.throws(() => decodeUploadPiece(new Uint8Array(0)), /header is incomplete/);
  assert.throws(() => decodeUploadPiece(frame.subarray(0, frame.byteLength - 1)), /header is incomplete/);
  assert.throws(() => decodeUploadPiece(new Uint8Array(20).fill(0xff)), /out of range/);
});

test("stream pieces carry the end flag, with or without media", () => {
  assert.deepEqual(decodeStreamPiece(encodeStreamPiece([], false)), { bytes: new Uint8Array(0), done: false });
  assert.deepEqual(decodeStreamPiece(encodeStreamPiece([], true)), { bytes: new Uint8Array(0), done: true });
  assert.deepEqual(decodeStreamPiece(encodeStreamPiece([new Uint8Array([1]), new Uint8Array([2, 3])], false)), {
    bytes: new Uint8Array([1, 2, 3]),
    done: false,
  });
});

test("malformed stream pieces are rejected", () => {
  assert.throws(() => decodeStreamPiece(new Uint8Array(0)), /Invalid stream piece/);
  assert.throws(() => decodeStreamPiece(new Uint8Array([2, 1, 1])), /Invalid stream piece/);
});
