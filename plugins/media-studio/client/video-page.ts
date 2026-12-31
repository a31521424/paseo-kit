// The page that plays media on iOS and Android. React Native has no media element, but Paseo's
// HtmlFrame runs a page in a WebView, which has `<video>` and Media Source Extensions. The page has
// no network and no logic of its own: it carries out `PageCommand`s and reports every change as a
// `PageEvent`. What to load, and when, is decided by the same StreamPlayer the browser uses.

/** Sent to the page. `source` numbers the media source a command is for; the page drops stale ones. */
export type PageCommand =
  | { do: "open"; source: number }
  | { do: "close"; source: number }
  | { do: "duration"; source: number; value: number }
  | { do: "buffer"; source: number; type: string }
  | { do: "offset"; source: number; value: number }
  /** Media as base64; a piece with `more` set is held until the one that completes it. */
  | { do: "append"; source: number; data: string; more: boolean }
  | { do: "remove"; source: number; start: number; end: number }
  | { do: "abort"; source: number }
  | { do: "type"; source: number; type: string }
  | { do: "end"; source: number }
  | { do: "seek"; value: number; seek: number }
  | { do: "play"; id: number }
  | { do: "pause" }
  | { do: "rate"; value: number }
  | { do: "mute"; value: boolean };

/** Sent by the page: what happened, and the state right after it. */
export interface PageEvent {
  on: string;
  source: number;
  /** The last seek the page has carried out, so a time from before a newer one can be told apart. */
  seek: number;
  time: number;
  paused: boolean;
  /** Playing without sound because no tap has reached the page yet. */
  silenced: boolean;
  buffered: [number, number][];
  /** `ready`: whether the WebView has Media Source Extensions, and takes H.264 with AAC. */
  streaming?: boolean;
  h264?: boolean;
  /** `played` and `refused`: the `play` command this answers. */
  id?: number;
  /** `refused` and `failed`. */
  name?: string;
  message?: string;
}

/**
 * WebViews start sound only from a tap inside the page (`mediaPlaybackRequiresUserAction` in
 * HtmlFrame), so the page reports taps on the picture and the player answers with `play` while the
 * tap still counts. When playback is started by a button outside the page before any tap, it runs
 * muted and the next tap turns the sound on.
 */
const SCRIPT = `(function () {
  var video = document.querySelector("video");
  var Source = window.ManagedMediaSource || window.MediaSource;
  var source = null, buffer = null, url = null, current = 0, seek = 0;
  var pieces = [], failed = null, muted = false, silenced = false, reported = 0;

  function ranges() {
    var result = [];
    try {
      for (var i = 0; i < buffer.buffered.length; i += 1) result.push([buffer.buffered.start(i), buffer.buffered.end(i)]);
    } catch (e) {}
    return result;
  }
  function post(on, extra) {
    var event = { on: on, source: current, seek: seek, time: video.currentTime, paused: video.paused, silenced: silenced, buffered: ranges() };
    for (var key in extra) event[key] = extra[key];
    window.parent.postMessage(event, "*");
  }
  function describe(error) {
    return { name: String(error && error.name), message: String((error && error.message) || error) };
  }

  function close() {
    source = buffer = failed = null;
    pieces = [];
    if (!url) return;
    video.pause();
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
    url = null;
  }
  function open(id) {
    close();
    current = id;
    source = new Source();
    source.addEventListener("sourceopen", function () { if (current === id) post("sourceopen"); }, { once: true });
    video.disableRemotePlayback = true;
    url = URL.createObjectURL(source);
    video.src = url;
  }
  function addBuffer(type) {
    var id = current, broken = false;
    try {
      buffer = source.addSourceBuffer(type);
      buffer.mode = "segments";
    } catch (error) {
      failed = error;
      return;
    }
    buffer.addEventListener("error", function () { broken = true; });
    buffer.addEventListener("updateend", function () {
      if (current !== id) return;
      if (broken) post("failed", { name: "Error", message: "This device could not decode the media" });
      else post("updateend");
      broken = false;
    });
  }
  function append(data, more) {
    var binary = atob(data);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    pieces.push(bytes);
    if (more) return;
    var whole = new Uint8Array(pieces.reduce(function (sum, piece) { return sum + piece.length; }, 0));
    pieces.reduce(function (at, piece) { whole.set(piece, at); return at + piece.length; }, 0);
    pieces = [];
    update(function () { buffer.appendBuffer(whole); });
  }
  /** Runs an update that ends with "updateend", or reports why it could not start. */
  function update(action) {
    try {
      if (failed) throw failed;
      action();
    } catch (error) {
      post("failed", describe(error));
    }
  }

  function play(id) {
    var started = function () { post("played", { id: id }); };
    var refused = function (error) { post("refused", Object.assign({ id: id }, describe(error))); };
    video.play().then(started, function (error) {
      if (!error || error.name !== "NotAllowedError" || video.muted) return refused(error);
      silenced = video.muted = true;
      video.play().then(started, function (again) {
        silenced = false;
        video.muted = muted;
        refused(again);
      });
    });
  }

  var commands = {
    open: function (c) { open(c.source); },
    close: function () { close(); },
    duration: function (c) { source.duration = c.value; },
    buffer: function (c) { addBuffer(c.type); },
    offset: function (c) { buffer.timestampOffset = c.value; },
    append: function (c) { append(c.data, c.more); },
    remove: function (c) { update(function () { buffer.remove(c.start, c.end); }); },
    abort: function () { buffer.abort(); },
    type: function (c) { buffer.changeType(c.type); },
    end: function () { source.endOfStream(); },
    seek: function (c) { seek = c.seek; video.currentTime = c.value; },
    play: function (c) { play(c.id); },
    pause: function () { video.pause(); },
    rate: function (c) { video.defaultPlaybackRate = video.playbackRate = c.value; },
    mute: function (c) { muted = c.value; if (!silenced) video.muted = muted; }
  };
  window.addEventListener("message", function (event) {
    if (event.source !== window.parent) return;
    var command = event.data;
    if (!command || !commands[command.do]) return;
    if (command.source !== undefined && command.do !== "open" && command.source !== current) return;
    try {
      commands[command.do](command);
    } catch (error) {
      // A setter the media source refused; the next append reports a source that is really broken.
    }
  });

  ["play", "pause", "waiting", "playing", "seeking", "seeked", "timeupdate", "ended", "canplay", "loadedmetadata"].forEach(function (name) {
    video.addEventListener(name, function () { post(name); });
  });
  // The playhead, ten times a second: every message is a trip to the app and a render there.
  function frame(now) {
    if (video.paused) return;
    if (now - reported >= 100) {
      reported = now;
      post("frame");
    }
    requestAnimationFrame(frame);
  }
  video.addEventListener("play", function () { requestAnimationFrame(frame); });
  document.addEventListener("click", function () {
    if (!silenced) return post("tap");
    silenced = false;
    video.muted = muted;
    if (video.paused) play(0);
    post("sound");
  });
  document.addEventListener("visibilitychange", function () { if (document.hidden) video.pause(); });

  post("ready", { streaming: !!Source, h264: !!Source && Source.isTypeSupported(__H264__) });
})();`;

/** `h264Type` is the MIME type asked about for `PageEvent.h264`. */
export function videoPage(h264Type: string): string {
  return `<style>
html, body { margin: 0; height: 100%; overflow: hidden; background: #000; -webkit-tap-highlight-color: transparent; -webkit-user-select: none; user-select: none; }
video { display: block; width: 100%; height: 100%; object-fit: contain; }
</style>
<video playsinline preload="auto"></video>
<script>${SCRIPT.replace("__H264__", JSON.stringify(h264Type))}</script>`;
}
