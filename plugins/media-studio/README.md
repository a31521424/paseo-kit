# media-studio

Review the images, video and audio your agents make: cards in the chat, a streaming player with a
filmstrip and waveform timeline, timecoded notes back to the agent, and uploads and downloads of
large files. Files on SSH hosts, such as a GPU render box, work too.

See [OVERVIEW.md](OVERVIEW.md) for what it does and its limits.

## Install

```bash
paseo plugin install github:a31521424/paseo-kit:plugins/media-studio
```

Or from a local clone of [paseo-kit](../../README.md):

```bash
cd plugins/media-studio && npm install
paseo plugin install "$PWD"
```

Requires Paseo 0.23.0 or later (daemon and app) with plugins enabled, and ffmpeg on the daemon host.

## How it works

| Piece | Where |
| --- | --- |
| Playback | `server/stream.ts` runs one ffmpeg per session writing fragmented MP4 from a start time; `client/web.ts` (`StreamPlayer`) appends it to a MediaSource and opens a new session when you seek outside the buffer. H.264 is copied from the keyframe at or before the seek point, or, when that keyframe is far back, a near-lossless "bridge" is encoded from the seek point to the next keyframe (keyframe index from `-skip_frame nokey`) and the copy continues there; everything else is converted. Each session reports its first sample's time, which becomes the SourceBuffer `timestampOffset`. |
| Playback on iOS and Android | React Native has no media element, so `client/video-surface.tsx` puts a page (`client/video-page.ts`) in Paseo's `HtmlFrame`. The page only carries out commands on its `<video>` and MediaSource; `client/remote-video.ts` gives them the browser's interface, and the same `StreamPlayer` drives both. `client/fullscreen.tsx` is its full screen. |
| Downloads on iOS and Android | `client/device.ts`: the plugin API cannot save a file, so this uses the app's own Expo modules (`FileSystem`, `ExpoSharing`) from `globalThis.expo.modules`. Without them the Download button is hidden. |
| Frames, filmstrip, waveform | `server/stills.ts`, cached on disk by `server/cache.ts`. |
| Hosts | `server/hosts.ts`: the daemon host, or `alias:/path` over multiplexed SSH, where the remote ffmpeg does the work. |
| Transfers | `server/transfer.ts` and `client/transfers.ts`: 1 MB upload and 4 MB download pieces over plugin RPC, out of order, into a hidden part file renamed when complete. Uploads resume: the upload ID is derived from folder, name, size and modification time, received ranges are saved under `~/.cache/paseo-media-studio/uploads`, and `upload.begin` returns them. The client retries with backoff, pauses, and hands unfinished uploads to the next copy of itself when Paseo reloads the plugin. |
| Agent tool and turn cards | `server/agent.ts`: `preview_media` through `agent.open.before`; a card appended after each turn's reply. `index.client.tsx` turns the tool call into the same card while it runs. |
| Composer pill | `client/pill.tsx` and `server/project.ts`: a "Media N" pill for agents whose folder holds video or audio over 256 KB, or at least 20 images; it opens the media panel. Setting `composerPill`. |
| Media folder | `mediaFolderOf` in `shared/media.ts`: workspace metadata `mediaFolder` replaces the workspace directory as the default root of the panel, the pill count and uploads. |
| `.ts` and `.mts` | Also TypeScript. The file panel does not claim them; scans and folder lists keep one only when its first bytes are a transport stream (`dropSourceCode` in `server/files.ts`). |

Upload pieces, download pieces and playback reads are binary RPC values. Paseo sends a value as
binary only when all of it is one `Uint8Array`, so an upload piece starts with a 20-byte header
(upload ID and offset) and a playback read with one flag byte (whether the stream ended); both are in
`shared/frames.ts`. Stills stay base64 in JSON: they are small and become data URIs. Playback polls
with long reads, behind `StreamSource`.

## Develop

```bash
npm run typecheck
npm test    # local and pretend-SSH transfers, frames, the phone page, and playback when ffmpeg is installed
paseo plugin reload media-studio
paseo plugin logs media-studio
```
