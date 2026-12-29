// Paseo sends an RPC value as binary only when the whole value is one Uint8Array, so the two calls
// that need something next to their bytes put it in a small header in front of them. Decoders
// return views into the message, not copies. No Node modules here: the app bundles this file too.

/** Hex digits in an upload ID; `uploadIdFor` in server/transfer.ts makes them. */
export const UPLOAD_ID_LENGTH = 24;
const UPLOAD_ID = new RegExp(`^[0-9a-f]{${UPLOAD_ID_LENGTH}}$`);
const ID_BYTES = UPLOAD_ID_LENGTH / 2;
const UPLOAD_HEADER_BYTES = ID_BYTES + 8;
const UINT32 = 2 ** 32;

export interface UploadPiece {
  uploadId: string;
  /** Where the bytes go in the file. */
  offset: number;
  bytes: Uint8Array;
}

/** `upload.write` input: upload ID (12 bytes), file offset (u64, big-endian), then the piece. */
export function encodeUploadPiece(uploadId: string, offset: number, bytes: Uint8Array): Uint8Array {
  if (!UPLOAD_ID.test(uploadId)) throw new Error("Invalid upload ID");
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error("Invalid upload offset");
  const frame = new Uint8Array(UPLOAD_HEADER_BYTES + bytes.byteLength);
  for (let index = 0; index < ID_BYTES; index += 1) frame[index] = parseInt(uploadId.slice(index * 2, index * 2 + 2), 16);
  const view = new DataView(frame.buffer);
  view.setUint32(ID_BYTES, Math.floor(offset / UINT32));
  view.setUint32(ID_BYTES + 4, offset % UINT32);
  frame.set(bytes, UPLOAD_HEADER_BYTES);
  return frame;
}

export function decodeUploadPiece(frame: Uint8Array): UploadPiece {
  if (frame.byteLength < UPLOAD_HEADER_BYTES) throw new Error("Invalid upload piece: the header is incomplete");
  let uploadId = "";
  for (let index = 0; index < ID_BYTES; index += 1) uploadId += frame[index]!.toString(16).padStart(2, "0");
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  const offset = view.getUint32(ID_BYTES) * UINT32 + view.getUint32(ID_BYTES + 4);
  if (!Number.isSafeInteger(offset)) throw new Error("Invalid upload piece: the offset is out of range");
  return { uploadId, offset, bytes: frame.subarray(UPLOAD_HEADER_BYTES) };
}

const STREAM_MORE = 0;
const STREAM_DONE = 1;

/** `media.stream.read` output: one flag byte that says whether the stream ended, then the media. */
export function encodeStreamPiece(chunks: readonly Uint8Array[], done: boolean): Uint8Array {
  const frame = new Uint8Array(1 + chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0));
  frame[0] = done ? STREAM_DONE : STREAM_MORE;
  let at = 1;
  for (const chunk of chunks) {
    frame.set(chunk, at);
    at += chunk.byteLength;
  }
  return frame;
}

export function decodeStreamPiece(frame: Uint8Array): { bytes: Uint8Array; done: boolean } {
  const flag = frame[0];
  if (flag !== STREAM_MORE && flag !== STREAM_DONE) throw new Error("Invalid stream piece");
  return { bytes: frame.subarray(1), done: flag === STREAM_DONE };
}
