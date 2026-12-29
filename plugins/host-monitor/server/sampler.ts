import { execFile, spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { statfs } from "node:fs/promises";
import os from "node:os";
import { createInterface, type Interface as ReadlineInterface } from "node:readline";
import { promisify } from "node:util";
import type { RpcOutput } from "@getpaseo/plugin";
import type { hostStatsRpc } from "../shared/stats";
import type { DiskUsage, HostSample, MemoryPressure, MemoryUsage } from "../shared/stats";

const execFileAsync = promisify(execFile);

const SAMPLE_INTERVAL_MS = 2000;
// Disk usage moves slowly; there is no point in asking the kernel every two seconds.
const DISK_INTERVAL_MS = 30_000;
const HISTORY_LENGTH = 90;
// Virtual interfaces and VPN tunnels mirror traffic already counted on the physical one.
export const IGNORED_INTERFACE = /^(lo|veth|docker|br-|virbr|tailscale|wg|tun|tap|zt)/;
const IGNORED_WINDOWS_INTERFACE =
  /hyper-v|vethernet|loopback|isatap|teredo|vmware virtual ethernet|virtualbox host-only|wintun|tailscale|wireguard|tap-windows/i;
// Read-only images (snap packages, CDs) are always full and are not space anyone can run out of.
const IGNORED_DISK_FS = new Set(["squashfs", "iso9660", "udf", "erofs"]);
// A stuck macOS tool must not hold up the sample; the previous reading is kept instead.
const MAC_COMMAND_TIMEOUT_MS = 1500;
// kern.memorystatus_vm_pressure_level, as defined by the kernel's kVMPressure* constants.
const MAC_PRESSURE_LEVELS: Record<string, MemoryPressure> = { "1": "normal", "2": "warning", "4": "critical" };
const DEFAULT_WINDOWS_NET_COUNTERS: readonly [string, string] = [
  "\\Network Interface(*)\\Bytes Received/sec",
  "\\Network Interface(*)\\Bytes Sent/sec",
];
const TYPEPERF_RESTART_MS = 60_000;
const PERFLIB_LOOKUP_TIMEOUT_MS = 5000;
// A process that exits this fast without a line means nvidia-smi is missing or broken.
const NVIDIA_FAST_FAIL_MS = 3000;
const NVIDIA_MAX_FAST_FAILURES = 3;
const NVIDIA_RESTART_DELAY_MS = 2000;
// Perflib counter IDs are fixed across every Windows display language:
// 510 = Network Interface, 264 = Bytes Received/sec, 506 = Bytes Sent/sec.
const PERFLIB_LOOKUP_SCRIPT =
  "[Console]::OutputEncoding=[Text.Encoding]::UTF8; " +
  "$c=(Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Perflib\\CurrentLanguage').Counter; " +
  "$m=@{}; for($i=0;$i -lt $c.Length-1;$i+=2){ if($c[$i] -in '510','264','506'){ $m[$c[$i]]=$c[$i+1] } }; " +
  "$m | ConvertTo-Json -Compress";

interface CpuTimes {
  idle: number;
  total: number;
}

interface NetworkTotals {
  rx: number;
  tx: number;
}

type NetworkReading =
  | { kind: "totals"; rx: number; tx: number; at: number }
  | {
      kind: "rates";
      rxBytesPerSec: number;
      txBytesPerSec: number;
      rxTotal: number;
      txTotal: number;
      at: number;
    };

interface NetworkSource {
  read(): NetworkReading | null;
  stop(): void;
}

export interface TypeperfColumns {
  rx: number[];
  tx: number[];
}

export interface WindowsNetworkOptions {
  spawnProcess?: typeof spawn;
  resolveLocalizedCounters?: () => Promise<readonly [string, string] | null>;
  sampleIntervalMs?: number;
  restartMs?: number;
}

/**
 * Linux: the aggregate line of /proc/stat. iowait counts as idle; steal counts as busy, since on a
 * VPS it is CPU time the guest wanted but the hypervisor gave elsewhere. os.cpus() omits both.
 */
function readProcCpuTimes(): CpuTimes | null {
  try {
    const line = readFileSync("/proc/stat", "utf8").split("\n", 1)[0] ?? "";
    if (!line.startsWith("cpu ")) return null;
    // user nice system idle iowait irq softirq steal; guest time is already inside user and nice.
    const [user = 0, nice = 0, system = 0, idle = 0, iowait = 0, irq = 0, softirq = 0, steal = 0] = line
      .trim()
      .split(/\s+/)
      .slice(1)
      .map(Number);
    return { idle: idle + iowait, total: user + nice + system + idle + iowait + irq + softirq + steal };
  } catch {
    return null;
  }
}

function readCpuTimes(): CpuTimes {
  const proc = readProcCpuTimes();
  if (proc) return proc;
  let idle = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    const { user, nice, sys, idle: cpuIdle, irq } = cpu.times;
    idle += cpuIdle;
    total += user + nice + sys + cpuIdle + irq;
  }
  return { idle, total };
}

/** Memory everywhere but macOS: Linux counts the page cache as free, other systems use os.freemem. */
function readMemory(): MemoryUsage {
  const totalBytes = os.totalmem();
  const usage = (usedBytes: number): MemoryUsage => ({
    totalBytes,
    usedBytes,
    cachedBytes: null,
    pressure: null,
  });
  try {
    const match = /^MemAvailable:\s+(\d+) kB/m.exec(readFileSync("/proc/meminfo", "utf8"));
    if (match) return usage(totalBytes - Number(match[1]) * 1024);
  } catch {
    // Not Linux: fall back to os.freemem below.
  }
  return usage(totalBytes - os.freemem());
}

/** `vm_stat` output as page counts by label, e.g. "Pages wired down", plus the page size. */
export function parseVmStat(output: string): { pageSize: number; pages: Map<string, number> } | null {
  const pageSize = /page size of (\d+) bytes/.exec(output);
  if (!pageSize) return null;
  const pages = new Map<string, number>();
  for (const line of output.split("\n")) {
    const match = /^"?([^":]+)"?:\s+(\d+)\.?$/.exec(line.trim());
    if (match) pages.set(match[1]!, Number(match[2]));
  }
  return { pageSize: Number(pageSize[1]), pages };
}

/**
 * Activity Monitor's accounting: used is app memory (anonymous pages that are not purgeable) plus
 * wired memory plus what the compressor occupies; cached files (file-backed and purgeable pages)
 * are dropped at once when an app needs room, so they count as neither used nor free. os.freemem
 * counts only pages that hold nothing at all, which makes a Mac with a large cache look full.
 */
export function macMemoryFromVmStat(output: string, totalBytes: number): Omit<MemoryUsage, "pressure"> | null {
  const parsed = parseVmStat(output);
  if (!parsed) return null;
  const { pageSize, pages } = parsed;
  const anonymous = pages.get("Anonymous pages");
  const fileBacked = pages.get("File-backed pages");
  const wired = pages.get("Pages wired down");
  const compressor = pages.get("Pages occupied by compressor");
  if (anonymous === undefined || fileBacked === undefined || wired === undefined || compressor === undefined) {
    return null;
  }
  const purgeable = pages.get("Pages purgeable") ?? 0;
  const clamp = (bytes: number) => Math.min(Math.max(bytes, 0), totalBytes);
  return {
    totalBytes,
    usedBytes: clamp((Math.max(anonymous - purgeable, 0) + wired + compressor) * pageSize),
    cachedBytes: clamp((fileBacked + purgeable) * pageSize),
  };
}

async function readMacPressure(): Promise<MemoryPressure | null> {
  try {
    const { stdout } = await execFileAsync(
      "/usr/sbin/sysctl",
      ["-n", "kern.memorystatus_vm_pressure_level"],
      { timeout: MAC_COMMAND_TIMEOUT_MS },
    );
    return MAC_PRESSURE_LEVELS[stdout.trim()] ?? null;
  } catch {
    return null;
  }
}

/** macOS: page counts from vm_stat and the pressure level from sysctl; null if vm_stat fails. */
async function readMacMemory(): Promise<MemoryUsage | null> {
  const totalBytes = os.totalmem();
  const [vmStat, pressure] = await Promise.all([
    execFileAsync("/usr/bin/vm_stat", [], { timeout: MAC_COMMAND_TIMEOUT_MS }).then(
      ({ stdout }) => stdout,
      () => null,
    ),
    readMacPressure(),
  ]);
  const memory = vmStat === null ? null : macMemoryFromVmStat(vmStat, totalBytes);
  return memory ? { ...memory, pressure } : null;
}

function readProcNetwork(): NetworkReading | null {
  let raw: string;
  try {
    raw = readFileSync("/proc/net/dev", "utf8");
  } catch {
    return null;
  }
  let rx = 0;
  let tx = 0;
  for (const line of raw.split("\n").slice(2)) {
    const [name, counters] = line.split(":");
    if (!name || !counters || IGNORED_INTERFACE.test(name.trim())) continue;
    const fields = counters.trim().split(/\s+/).map(Number);
    rx += fields[0] ?? 0;
    tx += fields[8] ?? 0;
  }
  return { kind: "totals", rx, tx, at: Date.now() };
}

function parseCsvLine(line: string): string[] | null {
  const trimmed = line.replace(/^\uFEFF/, "").trim();
  if (!trimmed.startsWith('"') || !trimmed.endsWith('"')) return null;
  return trimmed.slice(1, -1).split('","');
}

/**
 * The CSV header of typeperf: a timestamp column, then one column per interface for bytes received,
 * then the same interfaces for bytes sent. Virtual/tunnel adapters that mirror physical traffic are
 * excluded unless they are the only interfaces present (e.g. inside a VM).
 */
export function parseTypeperfHeader(line: string): TypeperfColumns | null {
  const fields = parseCsvLine(line);
  if (!fields || fields.length < 3 || (fields.length - 1) % 2 !== 0) return null;
  if (/^\d/.test(fields[0] ?? "") || !fields[1]?.includes("\\")) return null;
  const half = (fields.length - 1) / 2;
  const filtered: TypeperfColumns = { rx: [], tx: [] };
  const all: TypeperfColumns = { rx: [], tx: [] };
  for (let i = 1; i <= half; i++) {
    all.rx.push(i);
    all.tx.push(i + half);
    if (IGNORED_WINDOWS_INTERFACE.test(fields[i]!)) continue;
    filtered.rx.push(i);
    filtered.tx.push(i + half);
  }
  return filtered.rx.length > 0 ? filtered : all;
}

/** Bytes per second summed over the header's columns; typeperf leaves a value blank or -1 when missing. */
export function parseTypeperfRow(line: string, columns: TypeperfColumns): { rx: number; tx: number } | null {
  const fields = parseCsvLine(line);
  if (!fields || !/^\d/.test(fields[0] ?? "")) return null;
  const sum = (indices: number[]) =>
    indices.reduce((total, i) => {
      const value = Number(fields[i]);
      return Number.isFinite(value) && value > 0 ? total + value : total;
    }, 0);
  return { rx: sum(columns.rx), tx: sum(columns.tx) };
}

/** Parses the JSON map of Perflib counter IDs (510, 264, 506) into localized typeperf paths. */
export function parsePerflibCounterMap(raw: string): readonly [string, string] | null {
  try {
    const parsed: unknown = JSON.parse(raw.trim());
    if (typeof parsed !== "object" || parsed === null) return null;
    const map = parsed as Record<string, unknown>;
    const obj = map["510"];
    const rx = map["264"];
    const tx = map["506"];
    if (typeof obj !== "string" || typeof rx !== "string" || typeof tx !== "string") return null;
    if (!obj.trim() || !rx.trim() || !tx.trim()) return null;
    return [`\\${obj}(*)\\${rx}`, `\\${obj}(*)\\${tx}`];
  } catch {
    return null;
  }
}

async function resolveLocalizedWindowsNetCounters(): Promise<readonly [string, string] | null> {
  try {
    const { stdout } = await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", PERFLIB_LOOKUP_SCRIPT],
      { timeout: PERFLIB_LOOKUP_TIMEOUT_MS, windowsHide: true },
    );
    return parsePerflibCounterMap(stdout);
  } catch {
    return null;
  }
}

/**
 * Windows: one long-lived typeperf process (~5 MB) prints the byte rate of every network interface
 * on each sample interval. On non-English Windows where English counter paths are rejected, it
 * resolves localized counter names once from Perflib\CurrentLanguage and restarts typeperf.
 */
export function startWindowsNetwork(options: WindowsNetworkOptions = {}): NetworkSource {
  const spawnFn = options.spawnProcess ?? spawn;
  const resolveLocalized = options.resolveLocalizedCounters ?? resolveLocalizedWindowsNetCounters;
  const sampleIntervalMs = options.sampleIntervalMs ?? SAMPLE_INTERVAL_MS;
  const restartMs = options.restartMs ?? TYPEPERF_RESTART_MS;

  let latest: {
    rxBytesPerSec: number;
    txBytesPerSec: number;
    rxTotal: number;
    txTotal: number;
    at: number;
  } | null = null;
  let pendingRxSum = 0;
  let pendingTxSum = 0;
  let pendingCount = 0;
  let child: ChildProcess | null = null;
  let rl: ReadlineInterface | null = null;
  let startedAt = 0;
  let stopped = false;
  let counters: readonly [string, string] = DEFAULT_WINDOWS_NET_COUNTERS;
  let triedLocalized = false;
  let resolvingLocalized = false;

  const resetReading = () => {
    latest = null;
    pendingRxSum = 0;
    pendingTxSum = 0;
    pendingCount = 0;
  };

  const launch = (targetCounters: readonly [string, string]) => {
    startedAt = Date.now();
    const args = [targetCounters[0], targetCounters[1], "-si", String(sampleIntervalMs / 1000)];
    const proc = spawnFn("typeperf", args, {
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    child = proc;
    let columns: TypeperfColumns | null = null;
    const reader = proc.stdout ? createInterface({ input: proc.stdout }) : null;
    rl = reader;

    reader?.on("line", (line) => {
      if (!columns) {
        columns = parseTypeperfHeader(line);
        return;
      }
      const rates = parseTypeperfRow(line, columns);
      if (!rates) return;
      const at = Date.now();
      const seconds = latest ? Math.max((at - latest.at) / 1000, 0) : sampleIntervalMs / 1000;
      pendingRxSum += rates.rx;
      pendingTxSum += rates.tx;
      pendingCount += 1;
      latest = {
        rxBytesPerSec: rates.rx,
        txBytesPerSec: rates.tx,
        rxTotal: (latest?.rxTotal ?? 0) + rates.rx * seconds,
        txTotal: (latest?.txTotal ?? 0) + rates.tx * seconds,
        at,
      };
    });

    const cleanupProc = () => {
      reader?.close();
      if (child !== proc) return false;
      child = null;
      rl = null;
      return true;
    };

    proc.on("error", () => {
      if (cleanupProc()) resetReading();
    });

    proc.on("exit", () => {
      if (!cleanupProc()) return;
      if (!stopped && !columns && !triedLocalized) {
        triedLocalized = true;
        resolvingLocalized = true;
        void resolveLocalized()
          .then((localized) => {
            resolvingLocalized = false;
            if (
              !stopped &&
              localized &&
              (localized[0] !== counters[0] || localized[1] !== counters[1])
            ) {
              counters = localized;
              launch(counters);
            } else {
              resetReading();
            }
          })
          .catch(() => {
            resolvingLocalized = false;
            resetReading();
          });
        return;
      }
      resetReading();
    });
  };

  launch(counters);

  return {
    read() {
      if (!child && !stopped && !resolvingLocalized && Date.now() - startedAt >= restartMs) {
        launch(counters);
      }
      if (!latest) return null;
      if (pendingCount > 0) {
        latest = {
          ...latest,
          rxBytesPerSec: pendingRxSum / pendingCount,
          txBytesPerSec: pendingTxSum / pendingCount,
        };
        pendingRxSum = 0;
        pendingTxSum = 0;
        pendingCount = 0;
      }
      return { kind: "rates", ...latest };
    },
    stop() {
      stopped = true;
      rl?.close();
      rl = null;
      child?.kill();
      child = null;
    },
  };
}

interface Mount {
  device: string;
  mount: string;
  fsType: string;
}

export interface GpuReading {
  name: string;
  utilizationPercent: number;
  memoryUsedBytes: number;
  memoryTotalBytes: number;
}

interface GpuLine extends GpuReading {
  index: number;
}

export interface NvidiaSmiOptions {
  spawnProcess?: typeof spawn;
  sampleIntervalMs?: number;
  restartDelayMs?: number;
}

export interface GpuSource {
  read(): GpuReading[];
  stop(): void;
}

/**
 * One nvidia-smi CSV line with nounits: index, name, utilization percent, and used/total VRAM in
 * MiB. Lines with [N/A] fields, a non-numeric field, or a zero-sized total are not readings.
 */
export function parseNvidiaSmiLine(line: string): GpuLine | null {
  const fields = line.split(",").map((field) => field.trim());
  if (fields.length < 5) return null;
  const [index, name, utilization, used, total] = fields;
  if (!index || !/^\d+$/.test(index) || !name) return null;
  const util = Number(utilization);
  const usedMib = Number(used);
  const totalMib = Number(total);
  if (
    !Number.isFinite(util) ||
    !Number.isFinite(usedMib) ||
    !Number.isFinite(totalMib) ||
    totalMib <= 0
  ) {
    return null;
  }
  const mib = 1024 * 1024;
  return {
    index: Number(index),
    name,
    utilizationPercent: Math.min(Math.max(util, 0), 100),
    memoryUsedBytes: Math.max(usedMib, 0) * mib,
    memoryTotalBytes: totalMib * mib,
  };
}

/**
 * Windows and Linux: one long-lived nvidia-smi process looping over every GPU prints utilization
 * and VRAM on each sample interval. When the tool is missing or never produces a readable line,
 * sampling gives up quietly and the host reports no GPU; a healthy process that dies (driver
 * restart, sleep) comes back after a pause.
 */
export function startNvidiaSmi(options: NvidiaSmiOptions = {}): GpuSource {
  const spawnFn = options.spawnProcess ?? spawn;
  const sampleIntervalMs = options.sampleIntervalMs ?? SAMPLE_INTERVAL_MS;
  const restartDelayMs = options.restartDelayMs ?? NVIDIA_RESTART_DELAY_MS;

  const readings = new Map<number, GpuLine>();
  let child: ChildProcess | null = null;
  let rl: ReadlineInterface | null = null;
  let stopped = false;
  let fastFailures = 0;
  let produced = false;
  let startedAt = 0;
  let restartTimer: ReturnType<typeof setTimeout> | null = null;

  const cleanupProc = (proc: ChildProcess) => {
    rl?.close();
    rl = null;
    if (child !== proc) return false;
    child = null;
    return true;
  };

  const scheduleRestart = () => {
    if (stopped || restartTimer) return;
    restartTimer = setTimeout(() => {
      restartTimer = null;
      launch();
    }, restartDelayMs);
    restartTimer.unref?.();
  };

  const giveUp = () => {
    fastFailures = 0;
    readings.clear();
  };

  const launch = () => {
    startedAt = Date.now();
    produced = false;
    const proc = spawnFn(
      "nvidia-smi",
      [
        "--query-gpu=index,name,utilization.gpu,memory.used,memory.total",
        "--format=csv,noheader,nounits",
        "-lms",
        String(sampleIntervalMs),
      ],
      { stdio: ["ignore", "pipe", "ignore"], windowsHide: true },
    );
    child = proc;
    const reader = proc.stdout ? createInterface({ input: proc.stdout }) : null;
    rl = reader;

    reader?.on("line", (line) => {
      const reading = parseNvidiaSmiLine(line);
      if (!reading) return;
      produced = true;
      fastFailures = 0;
      readings.set(reading.index, reading);
    });

    // nvidia-smi is not installed or not runnable here; exit fires after error and returns early.
    proc.on("error", () => {
      if (!cleanupProc(proc)) return;
      fastFailures += 1;
      if (fastFailures >= NVIDIA_MAX_FAST_FAILURES) giveUp();
      else if (!stopped) scheduleRestart();
    });

    proc.on("exit", () => {
      if (!cleanupProc(proc)) return;
      if (stopped) return;
      if (!produced && Date.now() - startedAt < NVIDIA_FAST_FAIL_MS) {
        fastFailures += 1;
        if (fastFailures >= NVIDIA_MAX_FAST_FAILURES) giveUp();
        else if (!stopped) scheduleRestart();
        return;
      }
      if (!stopped) scheduleRestart();
    });
  };

  launch();

  return {
    read() {
      return [...readings.values()].map((reading) => ({
        name: reading.name,
        utilizationPercent: reading.utilizationPercent,
        memoryUsedBytes: reading.memoryUsedBytes,
        memoryTotalBytes: reading.memoryTotalBytes,
      }));
    },
    stop() {
      stopped = true;
      if (restartTimer) clearTimeout(restartTimer);
      restartTimer = null;
      rl?.close();
      rl = null;
      child?.kill();
      child = null;
    },
  };
}

/** /proc/mounts writes spaces and other awkward characters as octal escapes, e.g. "\040". */
function unescapeMountField(field: string): string {
  return field.replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(parseInt(octal, 8)));
}

/**
 * Linux: filesystems backed by a block device, one entry per device. Pseudo and memory-backed
 * filesystems are not disks, and network mounts are skipped because statfs on a dead server can
 * hang. A device mounted more than once (bind mounts, btrfs subvolumes) is counted once, under
 * its shortest mount point. Elsewhere, or when nothing qualifies (a container on overlayfs), the
 * root filesystem alone.
 */
function readLocalMounts(): Mount[] {
  let raw = "";
  try {
    raw = readFileSync("/proc/mounts", "utf8");
  } catch {
    // Not Linux: fall back to the root filesystem below.
  }
  const byDevice = new Map<string, Mount>();
  for (const line of raw.split("\n")) {
    const [device, mount, fsType] = line.split(" ").map(unescapeMountField);
    if (!device || !mount || !fsType || IGNORED_DISK_FS.has(fsType)) continue;
    if (!device.startsWith("/dev/") && fsType !== "zfs") continue;
    const seen = byDevice.get(device);
    if (!seen || mount.length < seen.mount.length) byDevice.set(device, { device, mount, fsType });
  }
  if (byDevice.size === 0) {
    // On macOS the root is always APFS (the Node versions Paseo runs on need macOS 11 or later), and
    // statfs reports the whole container: every volume in it, not just the system or data volume.
    return [{ device: "", mount: "/", fsType: process.platform === "darwin" ? "apfs" : "" }];
  }
  return [...byDevice.values()].sort((a, b) => a.mount.localeCompare(b.mount));
}

async function readDisks(): Promise<DiskUsage[]> {
  const disks = await Promise.all(
    readLocalMounts().map(async ({ device, mount, fsType }): Promise<DiskUsage | null> => {
      try {
        const fs = await statfs(mount);
        if (fs.blocks === 0) return null;
        // Like df: used is everything not free, so blocks reserved for root count as neither.
        const totalBytes = fs.blocks * fs.bsize;
        return {
          mount,
          device,
          fsType,
          totalBytes,
          usedBytes: totalBytes - fs.bfree * fs.bsize,
          availableBytes: fs.bavail * fs.bsize,
        };
      } catch {
        return null;
      }
    }),
  );
  return disks.filter((disk): disk is DiskUsage => disk !== null);
}

export type HostStats = RpcOutput<typeof hostStatsRpc>;

export function startSampler(): { read(): Promise<HostStats>; stop(): void } {
  const isMac = process.platform === "darwin";
  const history: HostSample[] = [];
  const network: NetworkSource =
    process.platform === "win32" ? startWindowsNetwork() : { read: readProcNetwork, stop() {} };
  const gpus: GpuSource = startNvidiaSmi();
  let latestGpus: GpuReading[] = [];
  let previousCpu = readCpuTimes();
  let previousNet = network.read();
  let rates = { rx: 0, tx: 0 };
  let networkTotals: NetworkTotals | null =
    previousNet === null
      ? null
      : previousNet.kind === "totals"
        ? { rx: previousNet.rx, tx: previousNet.tx }
        : { rx: previousNet.rxTotal, tx: previousNet.txTotal };
  let disks: DiskUsage[] = [];
  let diskRead: Promise<void> | null = null;
  let macMemory: MemoryUsage | null = null;
  let macMemoryRead: Promise<void> | null = null;
  let memory = readMemory();

  // vm_stat runs as a separate process, so each tick uses the reading the previous one started.
  const refreshMacMemory = () => {
    macMemoryRead ??= readMacMemory()
      .then((next) => {
        if (next) macMemory = next;
      })
      .finally(() => {
        macMemoryRead = null;
      });
    return macMemoryRead;
  };

  const tick = () => {
    const now = Date.now();
    const cpu = readCpuTimes();
    const net = network.read();
    if (!net) {
      rates = { rx: 0, tx: 0 };
      networkTotals = null;
    } else {
      switch (net.kind) {
        case "rates":
          rates = { rx: net.rxBytesPerSec, tx: net.txBytesPerSec };
          networkTotals = { rx: net.rxTotal, tx: net.txTotal };
          break;
        case "totals":
          if (previousNet?.kind === "totals" && net.at > previousNet.at) {
            const seconds = (net.at - previousNet.at) / 1000;
            rates = {
              rx: Math.max(net.rx - previousNet.rx, 0) / seconds,
              tx: Math.max(net.tx - previousNet.tx, 0) / seconds,
            };
          }
          networkTotals = { rx: net.rx, tx: net.tx };
          break;
        default: {
          const _exhaustive: never = net;
          return _exhaustive;
        }
      }
    }
    const totalDelta = cpu.total - previousCpu.total;
    const idleDelta = cpu.idle - previousCpu.idle;
    if (isMac) void refreshMacMemory();
    memory = macMemory ?? readMemory();

    latestGpus = gpus.read();
    let gpuPercent: number | null = null;
    let vramPercent: number | null = null;
    if (latestGpus.length > 0) {
      let utilSum = 0;
      let vramUsed = 0;
      let vramTotal = 0;
      for (const gpu of latestGpus) {
        utilSum += gpu.utilizationPercent;
        vramUsed += gpu.memoryUsedBytes;
        vramTotal += gpu.memoryTotalBytes;
      }
      gpuPercent = utilSum / latestGpus.length;
      vramPercent = vramTotal > 0 ? (vramUsed / vramTotal) * 100 : null;
    }

    const sample: HostSample = {
      at: now,
      cpuPercent: totalDelta > 0 ? (1 - idleDelta / totalDelta) * 100 : 0,
      memoryPercent: (memory.usedBytes / memory.totalBytes) * 100,
      rxBytesPerSec: rates.rx,
      txBytesPerSec: rates.tx,
      gpuPercent,
      vramPercent,
    };
    history.push(sample);
    if (history.length > HISTORY_LENGTH) history.shift();

    previousCpu = cpu;
    previousNet = net;
  };

  const refreshDisks = () => {
    // A slow disk must not pile up reads behind it.
    if (diskRead) return;
    diskRead = readDisks()
      .then((next) => {
        disks = next;
      })
      .catch(() => {})
      .finally(() => {
        diskRead = null;
      });
  };

  // On macOS the first sample waits for vm_stat, so the history does not open with os.freemem's figure.
  const firstSample = isMac ? refreshMacMemory().then(tick) : Promise.resolve(tick());
  refreshDisks();
  const timer = setInterval(tick, SAMPLE_INTERVAL_MS);
  const diskTimer = setInterval(refreshDisks, DISK_INTERVAL_MS);

  return {
    async read() {
      await firstSample;
      const cpus = os.cpus();
      const [one = 0, five = 0, fifteen = 0] = os.loadavg();
      const current = history[history.length - 1];
      return {
        hostname: os.hostname(),
        platform: `${os.type()} ${os.release()}`,
        uptimeSeconds: os.uptime(),
        cpuCount: cpus.length,
        cpuModel: cpus[0]?.model ?? "unknown",
        // Node reports zeros on Windows, which would read as an idle host.
        loadAverage: process.platform === "win32" ? null : [one, five, fifteen],
        memory,
        gpus: latestGpus,
        network: networkTotals
          ? { rxTotalBytes: networkTotals.rx, txTotalBytes: networkTotals.tx }
          : null,
        disks,
        sampleIntervalMs: SAMPLE_INTERVAL_MS,
        current: current ?? {
          at: Date.now(),
          cpuPercent: 0,
          memoryPercent: 0,
          rxBytesPerSec: 0,
          txBytesPerSec: 0,
          gpuPercent: null,
          vramPercent: null,
        },
        history: [...history],
      };
    },
    stop() {
      clearInterval(timer);
      clearInterval(diskTimer);
      network.stop();
      gpus.stop();
    },
  };
}
