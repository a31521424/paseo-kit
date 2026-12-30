# paseo-console

Turns one agent into the console of a project, with a board for its tasks, decisions and sub-agents. You can answer, annotate and correct on the board, and send it back to the console.

The interface, prompts and tool texts are in Chinese.

See [OVERVIEW.md](OVERVIEW.md) for what it shows, how it works and its limits.

## Install

```bash
paseo plugin install github:a31521424/paseo-kit:plugins/paseo-console
```

Or from a local clone of [paseo-kit](../../README.md):

```bash
cd plugins/paseo-console && npm install
paseo plugin install "$PWD"
```

Requires Paseo 0.23.0 or later with plugins enabled on the daemon. The plugin's RPCs keep the default `daemon.manage` permission, so only the host's owner can use the board.

## Data

| What | Where on the daemon host |
| --- | --- |
| Board, write log, finished batches | `~/.local/state/paseo-console/<agent id>/` |
| Files submitted by sub-agents | `~/.local/share/paseo-console/<project>/<batch>-<agent id prefix>/` |

## Develop

```bash
npm run typecheck
npm test
paseo plugin reload paseo-console
paseo plugin logs paseo-console
```

`npm test` runs against a temporary home directory (`test/register.mjs`), never your own boards.

Changing the prompts in `server/prompt.ts`, or a tool's name, description or input shape in `server/tools.ts`, reopens live console sessions once when the plugin reloads.
