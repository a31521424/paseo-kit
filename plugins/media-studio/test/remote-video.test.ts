import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { RemoteVideo } from "../client/remote-video";
import { videoPage, type PageEvent } from "../client/video-page";

// Runs the page's own script against a pretend `<video>` and MediaSource, joined to a RemoteVideo
// by JSON messages that arrive later and in order, as HtmlFrame delivers them.

class Target {
  private listeners: Record<string, ((event: object) => void)[]> = {};
  addEventListener(type: string, listener: (event: object) => void) {
    (this.listeners[type] ??= []).push(listener);
  }
  emit(type: string, event: object = {}) {
    for (const listener of this.listeners[type] ?? []) listener(event);
  }
}

class Video extends Target {
  currentTime = 0;
  paused = true;
  muted = false;
  playbackRate = 1;
  src = "";
  /** What the WebView allows: sound only once a tap reached the page. */
  tapped = false;
  play() {
    if (!this.tapped && !this.muted) return Promise.reject(Object.assign(new Error("tap first"), { name: "NotAllowedError" }));
    this.paused = false;
    this.emit("play");
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
  load() {}
  removeAttribute() {
    this.src = "";
  }
}

class Buffer extends Target {
  appended: number[][] = [];
  refuse: string | null = null;
  timestampOffset = 0;
  get buffered() {
    return { length: this.appended.length ? 1 : 0, start: () => this.timestampOffset, end: () => this.timestampOffset + this.appended.length };
  }
  appendBuffer(bytes: Uint8Array) {
    if (this.refuse) throw Object.assign(new Error("full"), { name: this.refuse });
    this.appended.push([...bytes]);
    queueMicrotask(() => this.emit("updateend"));
  }
}

function connect() {
  const video = new Video();
  const buffers: Buffer[] = [];
  class MediaSource extends Target {
    static isTypeSupported = () => true;
    constructor() {
      super();
      queueMicrotask(() => this.emit("sourceopen"));
    }
    addSourceBuffer(type: string) {
      if (type === "video/unknown") throw Object.assign(new Error("no decoder"), { name: "NotSupportedError" });
      buffers.push(new Buffer());
      return buffers.at(-1)!;
    }
  }
  const page = Object.assign(new Target(), {
    MediaSource,
    parent: { postMessage: (event: object) => setImmediate(receive, JSON.parse(JSON.stringify(event))) },
  });
  const document = Object.assign(new Target(), { querySelector: () => video, hidden: false });
  const frames: ((now: number) => void)[] = [];
  let ready: PageEvent | null = null;
  const remote = new RemoteVideo((command) => setImmediate(() => page.emit("message", { source: page.parent, data: JSON.parse(JSON.stringify(command)) })), true);
  const taps: string[] = [];
  function receive(event: PageEvent) {
    if (event.on === "ready") ready = event;
    else if (event.on === "tap") taps.push("tap");
    else remote.receive(event);
  }
  const script = /<script>([\s\S]*)<\/script>/.exec(videoPage("video/mp4"))![1]!;
  vm.runInNewContext(script, {
    window: page,
    document,
    URL: { createObjectURL: () => "blob:1", revokeObjectURL: () => undefined },
    atob,
    requestAnimationFrame: (callback: (now: number) => void) => frames.push(callback),
  });
  return { video, buffers, remote, taps, document, ready: () => ready, frame: (now: number) => frames.splice(0).forEach((callback) => callback(now)) };
}

const settled = async () => {
  for (let round = 0; round < 6; round += 1) await new Promise((resolve) => setImmediate(resolve));
};
const once = (target: { addEventListener(type: string, listener: (event: any) => void, options: { once: boolean }): void }, type: string) =>
  new Promise<any>((resolve) => target.addEventListener(type, resolve, { once: true }));

test("the page reports what the WebView can play", async () => {
  const { ready } = connect();
  await settled();
  assert.equal(ready()?.streaming, true);
  assert.equal(ready()?.h264, true);
});

test("media reaches the page's buffer whole, in order, and its ranges come back", async () => {
  const { buffers, remote } = connect();
  const output = remote.openOutput();
  output.attach();
  await once(output.source, "sourceopen");
  assert.equal(output.source.readyState, "open");
  const buffer = output.source.addSourceBuffer("video/mp4");
  buffer.timestampOffset = 5;
  // Longer than one message, with every byte value.
  const media = Uint8Array.from({ length: 1024 * 1024 }, (_, index) => (index * 7) % 256);
  buffer.appendBuffer(media);
  assert.equal(buffer.updating, true);
  await once(buffer, "updateend");
  assert.equal(buffer.updating, false);
  assert.deepEqual(buffers[0]!.appended, [[...media]]);
  assert.deepEqual([buffer.buffered.length, buffer.buffered.start(0), buffer.buffered.end(0)], [1, 5, 6]);
});

test("a refused append keeps the browser's error name, and later ones still work", async () => {
  const { buffers, remote } = connect();
  const output = remote.openOutput();
  output.attach();
  await once(output.source, "sourceopen");
  const buffer = output.source.addSourceBuffer("video/mp4");
  await settled();
  buffers[0]!.refuse = "QuotaExceededError";
  buffer.appendBuffer(new Uint8Array(1));
  assert.equal((await once(buffer, "error")).reason.name, "QuotaExceededError");
  buffers[0]!.refuse = null;
  buffer.appendBuffer(new Uint8Array(1));
  await once(buffer, "updateend");
});

test("a type the WebView cannot decode fails the first append", async () => {
  const { remote } = connect();
  const output = remote.openOutput();
  output.attach();
  await once(output.source, "sourceopen");
  const buffer = output.source.addSourceBuffer("video/unknown");
  buffer.appendBuffer(new Uint8Array(1));
  assert.equal((await once(buffer, "error")).reason.name, "NotSupportedError");
});

test("events of a closed source do not reach the next one", async () => {
  const { buffers, remote } = connect();
  const first = remote.openOutput();
  first.attach();
  await once(first.source, "sourceopen");
  first.source.addSourceBuffer("video/mp4").appendBuffer(new Uint8Array(1));
  first.detach();
  const second = remote.openOutput();
  second.attach();
  await once(second.source, "sourceopen");
  const buffer = second.source.addSourceBuffer("video/mp4");
  await settled();
  buffer.appendBuffer(new Uint8Array([2]));
  await once(buffer, "updateend");
  assert.deepEqual(buffers.at(-1)!.appended, [[2]]);
});

test("a time from before a seek does not move the playhead back", async () => {
  const { video, remote, frame } = connect();
  video.tapped = true;
  await remote.play();
  const seen: number[] = [];
  remote.watchFrames((time) => seen.push(time));
  video.currentTime = 1;
  frame(1000);
  remote.currentTime = 30;
  await settled();
  assert.equal(remote.currentTime, 30);
  assert.deepEqual(seen, []);
  frame(2000);
  await settled();
  assert.deepEqual(seen, [30]);
});

test("without a tap in the page it plays muted, and the tap turns the sound on", async () => {
  const { video, remote, taps, document } = connect();
  await remote.play();
  assert.deepEqual([video.paused, video.muted, remote.silenced], [false, true, true]);
  const sound = once(remote, "sound");
  video.tapped = true;
  document.emit("click");
  await sound;
  assert.deepEqual([video.paused, video.muted, remote.silenced, taps.length], [false, false, false, 0]);
  document.emit("click");
  await settled();
  assert.equal(taps.length, 1);
});

test("closing the player settles a play that is still waiting", async () => {
  const { remote } = connect();
  const playing = remote.play();
  remote.dispose();
  await assert.rejects(playing, { name: "AbortError" });
});
