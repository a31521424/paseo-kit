# host-monitor

CPU, GPU, memory, disk and network usage of the daemon host in the sidebar footer. GPU figures come from `nvidia-smi` and appear only when a readable NVIDIA GPU is present. An optional Latency line, off by default, shows round-trip time through Paseo plugin RPC, with recent history and failure details on press. Per-metric switches (CPU, GPU, RAM, VRAM, disk, network speeds; all on by default) hide figures from the sidebar line and the popover. The Combine setting (off by default) merges CPU/GPU and RAM/VRAM into one Compute and one Memory figure in the sidebar line.

See [OVERVIEW.md](OVERVIEW.md) for what it shows, how it works and its limits.

## Install

```bash
paseo plugin install github:a31521424/paseo-kit:plugins/host-monitor
```

Or from a local clone of [paseo-kit](../../README.md):

```bash
cd plugins/host-monitor && npm install
paseo plugin install "$PWD"
```

Requires Paseo 0.11.1 or later with plugins enabled on the daemon.

## Develop

```bash
npm run typecheck
npm test
paseo plugin reload host-monitor
paseo plugin logs host-monitor
```
