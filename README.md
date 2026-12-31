# paseo-kit

[![typecheck](https://github.com/a31521424/paseo-kit/actions/workflows/typecheck.yml/badge.svg)](https://github.com/a31521424/paseo-kit/actions/workflows/typecheck.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

English | [简体中文](README.zh-CN.md)

A collection of [Paseo](https://paseo.sh) plugins. Each plugin lives in `plugins/<id>/` and is a
complete, self-contained Paseo plugin project.

## Plugins

| ID | Name | What it does |
| --- | --- | --- |
| [`host-monitor`](plugins/host-monitor) | Host monitor | CPU, RAM, disk and network speed of the daemon host in the sidebar footer, with a history popover. |
| [`ccusage-stats`](plugins/ccusage-stats) | Token usage | Token usage and estimated cost of your coding agents via [ccusage](https://github.com/ccusage/ccusage): today's total, day/week/month breakdown by agent, a per-session composer pill, and optional Claude plan limits. |
| [`file-download`](plugins/file-download) | Download file | Cmd+S or Ctrl+S downloads the file you are previewing, including files outside the workspace such as `/tmp`. |
| [`media-studio`](plugins/media-studio) | Media studio | Review the images, video and audio agents make: chat cards, a streaming player with a filmstrip and waveform timeline, timecoded notes to the agent, large uploads and downloads, files on SSH hosts. |
| [`paseo-console`](plugins/paseo-console) | Console board | Turns an agent into a project console with a board: tasks, priorities, stages, open decisions, sub-agent status, and notes sent back to the console. The interface and prompts are in Chinese. |

### host-monitor

- One sidebar footer line: CPU, RAM and disk percentage with small meters, then download and upload speed under one icon.
- Yellow above 70%, red above 90%; on a narrow sidebar network speed is dropped first, then disk.
- Popover with about three minutes of history per metric, usage of each local disk, uptime and load average.
- Optional **Latency** line (off by default): round-trip time from the app to the host, with history and lost requests.
- **Host monitor** screen with the same readout. Its header host picker selects the host the sidebar line shows.
- Samples every 2 s on the daemon, keeps history in memory. Network speed needs Linux or Windows.
- In a Linux container with a CPU or memory limit (cgroup v2), CPU, RAM and uptime describe the container, and CPU pressure replaces the host's load average; a Host section in the popover keeps the machine's own CPU, RAM, load and uptime.
- A disk mounted in several places is one row listing its mount points; the settings can hide disks by mount point, or add paths and whole block devices the detection skips.

### ccusage-stats

- Sidebar footer line with today's tokens, a meter of today's cost against your typical day (median of active days in the last 28) and estimated cost.
- Popover with day / week / month totals, change against the previous period and a stacked chart;
  the day view also states your typical day and average daily cost.
- Full **Token usage** screen (also in the Command Center): 30 days / 12 weeks / 12 months of history,
  cost per million tokens, cache hit rate, per-agent and per-model breakdown, recent sessions.
- A composer pill on each agent with the token total of its current provider session.
- Counts every agent ccusage supports (Claude Code, Codex, Gemini CLI, OpenCode, Amp, ...).
  Costs are offline estimates at API list prices. Nothing is sent off the host.
- Optional, off by default: Claude plan limits (5-hour and weekly) in the sidebar, popover and
  Details screen. When turned on in the plugin settings, the daemon runs Claude Code's own
  `/usage` on its host (at most every 5 minutes, only while Paseo is open; an interactive session
  through `script` for `claude setup-token` tokens). Claude Code fetches the numbers with its own
  sign-in; the plugin never reads a Claude token and makes no network requests itself.

### file-download

Since [Paseo 0.18.2](https://paseo.sh/changelog#release-0.18.2), chat file links and file tabs have a Download menu item. Skip this plugin if the menu is enough.

- Cmd+S on macOS or Ctrl+S on Windows and Linux downloads the file preview you are looking at,
  including files outside the workspace such as `/tmp` output. "Download current file" in the
  Command Center does the same.
- On any other tab, such as an agent, the shortcut does nothing. Inside Paseo's file editor it still
  saves your edits.
- "Open downloads" lists the downloads since the page loaded; nothing is discovered or listed on its own.
- Transfers go in 4 MB pieces over the Paseo connection, so they work through relays and reverse
  proxies. Up to 1 GB per file. Desktop app and browser only.

### media-studio

- Agents get a `preview_media` tool that shows a render, cut, frame or mix in the chat as a card
  with a player. After each turn, a card below the reply collects the media the turn showed and the
  media files it created or changed.
- The player streams from the daemon, so large files start in about a second and seek instantly.
  H.264 plays as it is; other formats become a 720p proxy on the fly (VideoToolbox or NVENC when
  available). Timeline with timecode, filmstrip, waveform, hover frames, frame steps, in and out
  points, loop and editor keys.
- Long-GOP renders seek in about a second: the stretch from the playhead to the next keyframe is
  encoded on the fly at near-original quality, then the original takes over.
- Editor tools: playback position, in/out and speed remembered per file (across tab switches,
  reloads and re-renders), type a timecode to jump, flip between two versions at the same moment,
  safe-area and 9:16 / 4:5 / 1:1 crop guides, and EBU R128 loudness and true peak against −14 LUFS.
- Notes to an agent carry the file, timecode, in/out range and the current frame as an image. They
  can be sent while the agent works (they join its current task), are listed and pinned on the
  timeline, and copy out as a timecoded list.
- **Media** panel: recent media or folders, uploads by button or drag and drop, downloads written to
  disk as they arrive. Transfers go over the Paseo connection in 4 MB pieces, so direct connections,
  reverse proxies and tunnels work without an extra port.
- Files on an SSH host (`alias:/path`, aliases from `~/.ssh/config`) are processed by that host's
  ffmpeg, for agents that render on a GPU server.
- Needs ffmpeg on the daemon host. Playback and uploads need the desktop
  app or a browser.

### paseo-console

- `/console <scope>` turns the current agent into a console and opens its board; `/console-exit` ends the role and keeps the board as a record.
- The console keeps the board through its own tools, in batches with acceptance criteria and milestones, or as a weekly stream.
- Sub-agents it starts report progress and hand in artifacts on their task card. The board points out where it disagrees with what Paseo shows.
- Answer decisions, correct choices, change priorities and leave notes on the board, then send them to the console in one message.
- Board state stays on the daemon host. The interface, prompts and tool texts are in Chinese.

See each plugin's `OVERVIEW.md` for details and limits.

## Migrating older installations

- [Paseo 0.19.0](https://paseo.sh/changelog#release-0.19.0) fixed `<br>` inside Markdown table cells. After upgrading the app, run `paseo plugin remove br-table-hotfix` if installed.
- [Paseo 0.21.0](https://paseo.sh/changelog#release-0.21.0) added **Archived agents** to the workspace menu and Command Center. [0.21.3](https://paseo.sh/changelog#release-0.21.3) added Cmd/Ctrl+Shift+T and **Undo** after closing a tab. Once all clients have upgraded, run `paseo plugin remove tab-recovery` if installed.
- Plugins are installed per daemon. If older clients still need either plugin, use the [last revision with both plugins](https://github.com/a31521424/paseo-kit/tree/024c18102c0bbab963f21cf5eac702dcfcb625e5/plugins). For directory installs, migrate before pulling this update.
- All plugins now need Paseo 0.23.0, for binary transfers and per-RPC permissions. On an older Paseo, install the last compatible revision by adding `--ref 7952b362ff93fb2af53bb346529b5ad1d432b724` to the install command (`paseo-console` is not in it).

## Requirements

- Paseo **0.23.0** or later (daemon and app).
- Plugins enabled on the daemon: **Settings → Plugins → Enable plugins**, or `"pluginsEnabled": true`
  in the daemon's `config.json` followed by `paseo reload`.
- Node.js with npm on the daemon host (for installing dependencies).

## Dependencies

paseo-kit does not vendor any third-party code. Dependencies are declared per plugin in
`plugins/<id>/package.json` and pinned by the committed `package-lock.json`.

**Runtime environment**

| Dependency | Version | Notes |
| --- | --- | --- |
| [Paseo](https://github.com/getpaseo/paseo) daemon and app | >= 0.23.0 | Declared as `requirements.paseo` in each `paseo-plugin.json`. |
| Node.js and npm | Node 22+ recommended | On the daemon host, for installing dependencies and the `ccusage-stats` build step. |
| Linux `/proc` | - | `host-monitor` network speed, available memory and the disk list. Windows also shows network speed (through `typeperf`); other systems show CPU, RAM and the root disk only. |
| ffmpeg (ffprobe optional) | 6 or later recommended | On the daemon host for `media-studio`, with libx264; also on any SSH host whose files it previews. |
| `ssh` client | - | Only for `media-studio` files on SSH hosts; keys must work without a prompt. |

**Runtime npm dependencies** (installed with the plugin)

| Package | Version | License | Used by |
| --- | --- | --- | --- |
| [`ccusage`](https://github.com/ccusage/ccusage) | 20.1.7 | MIT | `ccusage-stats` |
| `@ccusage/ccusage-<platform>-<arch>` | 20.1.7 | MIT | `ccusage-stats` (native binary, optional dependency of `ccusage`) |

`host-monitor`, `file-download`, `media-studio` and `paseo-console` have no runtime npm dependencies.

**Provided by Paseo at runtime** (`devDependencies`, installed locally only for typechecking)

| Package | Version | License |
| --- | --- | --- |
| [`@getpaseo/plugin`](https://github.com/getpaseo/paseo) | 0.23.0 | Apache-2.0 (Paseo) |
| `react` | 19.1.0 | MIT |
| `react-native` | 0.81.5 | MIT |
| `@tanstack/react-query` | ^5.90.11 | MIT |
| `zod` | ^4.4.3 | MIT |

**Development only**

| Package | Version | License |
| --- | --- | --- |
| `typescript` | ^5.9.3 | Apache-2.0 |
| `@types/node` | ^22.0.0 | MIT |
| `@types/react` | ~19.2.0 | MIT |

## Install

### Install with an agent

Copy this prompt into a Paseo agent running on the target machine. It installs or updates all
plugins from GitHub. To install only some, remove the other IDs from step 3.

```text
Install the paseo-kit Paseo plugins from https://github.com/a31521424/paseo-kit on this machine's Paseo daemon. Never restart the Paseo daemon; it would kill running agents.
1. Run `paseo --version` and check the daemon and app versions. Both must be 0.23.0 or later. Run `npm --version`; npm must be on the daemon's PATH because ccusage-stats runs `npm ci --omit=dev` when it installs.
2. Get `home` from `paseo daemon status --json` and read `pluginsEnabled` in `<home>/config.json` (missing means false). If it is not true, stop and ask me before enabling it, and warn me that plugins are trusted, unsandboxed code with access to this machine. If I agree, set only that field to true, keep the rest of the file, and run `paseo reload --json`.
3. Run `paseo plugin ls`. For each ID in `host-monitor`, `ccusage-stats`, `file-download`, `media-studio` and `paseo-console`: if it is not installed, run `paseo plugin install github:a31521424/paseo-kit:plugins/<id>`; if its SOURCE is already this GitHub repository, run `paseo plugin update <id> --yes`; if it is installed from any other source, ask me before removing and reinstalling it.
4. Run `paseo plugin ls` and require every plugin to be `running` with no error. If one fails, show me its error and `paseo plugin logs <id>`.
5. Report each plugin's SOURCE and REVISION.
```

### From GitHub

```bash
paseo plugin install github:a31521424/paseo-kit:plugins/host-monitor
paseo plugin install github:a31521424/paseo-kit:plugins/ccusage-stats
paseo plugin install github:a31521424/paseo-kit:plugins/file-download
paseo plugin install github:a31521424/paseo-kit:plugins/media-studio
paseo plugin install github:a31521424/paseo-kit:plugins/paseo-console
```

`ccusage-stats` declares `build: [["npm", "ci", "--omit=dev"]]`, so Paseo installs the bundled
ccusage binary from the committed lockfile. The other plugins only use host-provided libraries.
Update later with `paseo plugin update <id>`.

### From a local clone

```bash
git clone https://github.com/a31521424/paseo-kit.git
cd paseo-kit
npm run install:all

paseo plugin install "$PWD/plugins/host-monitor"
paseo plugin install "$PWD/plugins/ccusage-stats"
paseo plugin install "$PWD/plugins/file-download"
paseo plugin install "$PWD/plugins/media-studio"
paseo plugin install "$PWD/plugins/paseo-console"
paseo plugin ls
```

Paseo loads directory plugins from the source directory itself. If you move the clone, run
`paseo plugin remove <id>` and install again from the new absolute path.

## Development

```bash
npm run typecheck              # all plugins; or `npm run typecheck` inside plugins/<id>
npm test                       # unit tests of all plugins
paseo plugin reload <id>       # load source changes
paseo plugin ls                # require status "running" with no error
paseo plugin logs <id>         # stdout/stderr of the plugin's daemon subprocess
```

Do not restart the daemon to pick up plugin changes. `paseo plugin reload <id>` is enough, and a
restart kills running agents.

Client code must work on desktop and mobile: React Native primitives only, text colors from
`theme.colors`, spacing from `layout.compact`. Audit client code with:

```bash
rg -n "document\.|window\.|localStorage|navigator\.|<[a-z]+[ >]|className=|onClick=" plugins/*/client/
```

TypeScript generics such as `useState<number | null>` also match. Anything else outside
`client/web.ts` is a bug.

### Repository layout

```text
paseo-kit/
  package.json            root scripts only: install:all, typecheck, test
  docs/archive/           records of finished changes
  plugins/
    <id>/
      paseo-plugin.json   manifest: id, name, description, requirements.paseo
      OVERVIEW.md         listing page shown inside Paseo
      package.json
      package-lock.json
      tsconfig.json
      index.client.tsx    app entry
      index.server.ts     daemon entry
      client/  server/  shared/  test/
```

This repository intentionally does **not** use npm workspaces. Each plugin installs its own
dependencies in `plugins/<id>/node_modules`. `ccusage-stats` looks for the native ccusage binary in
its own plugin directory, so hoisting dependencies to the root would break it.

### Adding a plugin

```bash
paseo plugin init "$PWD/plugins/<id>"
cd plugins/<id>
npm install
```

Pin `@getpaseo/plugin` to the first version that supports the APIs you use and set
`requirements.paseo` accordingly. Use the existing `tsconfig.json`, match the package name to the ID,
and write a factual `OVERVIEW.md`. Plugin RPCs are owner-only unless they declare `permissions`; open one
to collaborators only when it exposes nothing beyond what they can already see. Add it to the plugin table above and to the CI matrix in
`.github/workflows/typecheck.yml`.

## Trust and security

Paseo plugins are **trusted, unsandboxed code**. Server code runs as a daemon subprocess with full
access to the daemon machine's files, processes, credentials and network. Client code runs inside the
Paseo app. Read the source before installing any plugin, including these. Never commit credentials,
and never log them from plugin code.

## License

Licensed under the [Apache License, Version 2.0](LICENSE), the same license as
[Paseo](https://github.com/getpaseo/paseo). See [NOTICE](NOTICE). Third-party dependencies keep their
own licenses, listed under [Dependencies](#dependencies).
