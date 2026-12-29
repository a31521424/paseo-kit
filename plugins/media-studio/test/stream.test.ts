import { temp } from "./temp-home";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { decodeStreamPiece } from "../shared/frames";
import { STREAM_READ_BYTES } from "../shared/rpc";
import { locate } from "../server/hosts";
import { createStreamer } from "../server/stream";

const clip = path.join(temp, "clip.mp4");
const made = spawnSync(
  "ffmpeg",
  ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x240:r=25:d=4", "-f", "lavfi", "-i", "sine=d=4", "-c:v", "libx264", "-g", "25", "-c:a", "aac", clip],
  { timeout: 30_000 },
);
const skip = made.status === 0 ? false : "ffmpeg with libx264 is not available";

const streamer = createStreamer();
after(() => streamer.dispose());

async function readAll(sessionId: string): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  for (;;) {
    const { bytes, done } = decodeStreamPiece(await streamer.read(sessionId));
    assert.ok(bytes.byteLength <= STREAM_READ_BYTES);
    parts.push(bytes);
    if (done) return Buffer.concat(parts);
  }
}

test("a stream reads to its end as a playable fragmented MP4", { skip }, async () => {
  const session = await streamer.open({ location: await locate(clip), start: 0, quality: "original", h264: true, hardware: false });
  assert.equal(session.mode, "copy");
  const media = await readAll(session.sessionId);
  assert.equal(media.toString("latin1", 4, 8), "ftyp");
  const copy = path.join(temp, "copy.mp4");
  await fs.writeFile(copy, media);
  const frames = (file: string) =>
    spawnSync("ffmpeg", ["-v", "error", "-i", file, "-map", "0:v", "-f", "framemd5", "-"], { encoding: "utf8" })
      .stdout.split("\n")
      .filter((line) => line && !line.startsWith("#"))
      .map((line) => line.split(",").at(-1)!.trim());
  assert.equal(frames(clip).length, 100);
  assert.deepEqual(frames(copy), frames(clip));
  await assert.rejects(streamer.read(session.sessionId), /expired/);
});

test("closed and unknown sessions are reported as expired", { skip }, async () => {
  const session = await streamer.open({ location: await locate(clip), start: 2, quality: "480", h264: true, hardware: false });
  assert.ok(decodeStreamPiece(await streamer.read(session.sessionId)).bytes.byteLength > 0);
  streamer.close(session.sessionId);
  await assert.rejects(streamer.read(session.sessionId), /expired/);
  await assert.rejects(streamer.read("nope"), /expired/);
});
