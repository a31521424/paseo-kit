import type { PageCommand, PageEvent } from "./video-page";
import type { DetachedVideo, Listenable, MediaOutput, MediaSourceLike, SourceBufferLike, TimeRangesLike } from "./web";

// The app's end of the page in video-page.ts: a video and its media source with the interface the
// browser's have, kept up to date from the page's events. No React Native here, so tests can run
// both ends against each other.

/** Base64 grows media by a third and HtmlFrame takes 4 MB per message; smaller also blocks less. */
const PIECE_BYTES = 768 * 1024;
/** Arguments per call; Hermes keeps them on a small stack. */
const CHARS = 0x2000;

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let at = 0; at < bytes.length; at += CHARS) binary += String.fromCharCode(...bytes.subarray(at, at + CHARS));
  return btoa(binary);
}

class Emitter implements Listenable {
  private readonly listeners = new Map<string, Map<(event: any) => void, boolean>>();

  addEventListener(type: string, listener: (event: any) => void, options?: { once?: boolean }): void {
    const added = this.listeners.get(type) ?? new Map<(event: any) => void, boolean>();
    this.listeners.set(type, added.set(listener, options?.once === true));
  }

  removeEventListener(type: string, listener: (event: any) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  emit(type: string, event: object = {}): void {
    for (const [listener, once] of [...(this.listeners.get(type) ?? [])]) {
      if (once) this.removeEventListener(type, listener);
      listener(event);
    }
  }
}

function timeRanges(ranges: readonly [number, number][]): TimeRangesLike {
  return { length: ranges.length, start: (index) => ranges[index]![0], end: (index) => ranges[index]![1] };
}

class RemoteSourceBuffer extends Emitter implements SourceBufferLike {
  updating = false;
  buffered: TimeRangesLike = timeRanges([]);
  /** The page always uses this mode. */
  mode = "segments";
  private readonly owner: RemoteMediaSource;
  private offset = 0;

  constructor(owner: RemoteMediaSource) {
    super();
    this.owner = owner;
  }

  get timestampOffset(): number {
    return this.offset;
  }

  set timestampOffset(value: number) {
    this.offset = value;
    this.owner.reopen();
    this.owner.send({ do: "offset", value });
  }

  appendBuffer(bytes: Uint8Array): void {
    this.start();
    for (let at = 0; at < bytes.length; at += PIECE_BYTES) {
      this.owner.send({ do: "append", data: toBase64(bytes.subarray(at, at + PIECE_BYTES)), more: at + PIECE_BYTES < bytes.length });
    }
  }

  remove(start: number, end: number): void {
    this.start();
    this.owner.send({ do: "remove", start, end });
  }

  abort(): void {
    this.owner.send({ do: "abort" });
  }

  changeType(type: string): void {
    this.owner.send({ do: "type", type });
  }

  /** The page finished the update in progress, or could not carry it out. */
  settle(reason: Error | null): void {
    if (!this.updating) return;
    this.updating = false;
    if (reason) this.emit("error", { reason });
    else this.emit("updateend");
  }

  private start(): void {
    this.updating = true;
    this.owner.reopen();
  }
}

/** `PageCommand` without the source number, for each command that has one. */
type SourceCommand = PageCommand extends infer Command ? (Command extends { source: number } ? Omit<Command, "source"> : never) : never;

class RemoteMediaSource extends Emitter implements MediaSourceLike {
  readyState: MediaSourceLike["readyState"] = "closed";
  buffer: RemoteSourceBuffer | null = null;
  readonly id: number;
  private readonly post: (command: PageCommand) => void;

  constructor(id: number, post: (command: PageCommand) => void) {
    super();
    this.id = id;
    this.post = post;
  }

  send(command: SourceCommand): void {
    this.post({ ...command, source: this.id } as PageCommand);
  }

  set duration(value: number) {
    this.send({ do: "duration", value });
  }

  addSourceBuffer(type: string): RemoteSourceBuffer {
    this.buffer = new RemoteSourceBuffer(this);
    this.send({ do: "buffer", type });
    return this.buffer;
  }

  endOfStream(): void {
    this.readyState = "ended";
    this.send({ do: "end" });
  }

  /** A source that ended opens again when its buffer changes. */
  reopen(): void {
    if (this.readyState === "ended") this.readyState = "open";
  }
}

export class RemoteVideo extends Emitter implements DetachedVideo {
  paused = true;
  /** Playing without sound until the picture is tapped; see video-page.ts. */
  silenced = false;
  isConnected = true;
  readonly h264: boolean;
  private readonly post: (command: PageCommand) => void;
  private time = 0;
  private seeks = 0;
  private rate = 1;
  private silent = false;
  private sources = 0;
  private source: RemoteMediaSource | null = null;
  private calls = 0;
  private readonly playing = new Map<number, { resolve(): void; reject(error: Error): void }>();
  private readonly frames = new Set<(time: number) => void>();

  constructor(post: (command: PageCommand) => void, h264: boolean) {
    super();
    this.post = post;
    this.h264 = h264;
  }

  get currentTime(): number {
    return this.time;
  }

  set currentTime(value: number) {
    this.time = value;
    this.seeks += 1;
    this.post({ do: "seek", value, seek: this.seeks });
  }

  get playbackRate(): number {
    return this.rate;
  }

  set playbackRate(value: number) {
    this.rate = value;
    this.post({ do: "rate", value });
  }

  get muted(): boolean {
    return this.silent;
  }

  set muted(value: boolean) {
    this.silent = value;
    this.post({ do: "mute", value });
  }

  play(): Promise<void> {
    this.paused = false;
    this.calls += 1;
    const id = this.calls;
    return new Promise((resolve, reject) => {
      this.playing.set(id, { resolve, reject });
      this.post({ do: "play", id });
    });
  }

  pause(): void {
    this.paused = true;
    this.post({ do: "pause" });
  }

  watchFrames(callback: (time: number) => void): () => void {
    this.frames.add(callback);
    return () => void this.frames.delete(callback);
  }

  openOutput(): MediaOutput {
    this.sources += 1;
    const source = new RemoteMediaSource(this.sources, this.post);
    return {
      source,
      attach: () => {
        this.source = source;
        source.send({ do: "open" });
      },
      detach: () => {
        if (this.source === source) this.source = null;
        source.send({ do: "close" });
      },
    };
  }

  receive(event: PageEvent): void {
    this.paused = event.paused;
    this.silenced = event.silenced;
    if (event.seek === this.seeks) this.time = event.time;
    const call = event.id === undefined ? undefined : this.playing.get(event.id);
    if (call) {
      this.playing.delete(event.id!);
      if (event.on === "played") call.resolve();
      else call.reject(namedError(event));
    }
    const source = this.source?.id === event.source ? this.source : null;
    if (source?.buffer) source.buffer.buffered = timeRanges(event.buffered);
    if (event.on === "sourceopen" && source) {
      source.readyState = "open";
      source.emit("sourceopen");
    } else if (event.on === "updateend" || event.on === "failed") {
      source?.buffer?.settle(event.on === "failed" ? namedError(event) : null);
    } else if (event.on === "frame") {
      if (event.seek === this.seeks) for (const callback of [...this.frames]) callback(event.time);
    } else {
      this.emit(event.on);
    }
  }

  /** The page is gone. */
  dispose(): void {
    this.isConnected = false;
    this.paused = true;
    for (const { reject } of this.playing.values()) reject(namedError({ name: "AbortError", message: "The player was closed" }));
    this.playing.clear();
  }
}

/** Callers tell errors apart by the browser's names, such as AbortError and QuotaExceededError. */
function namedError({ name, message }: Pick<PageEvent, "name" | "message">): Error {
  const error = new Error(message ?? "Playback failed");
  error.name = name ?? "Error";
  return error;
}
