import { execFile, spawn, type ChildProcess } from "node:child_process";
import { readFileSync, type Stats } from "node:fs";
import { stat, statfs } from "node:fs/promises";
import os from "node:os";
import { createInterface, type Interface as ReadlineInterface } from "node:readline";
import { promisify } from "node:util";
import type { RpcOutput } from "@getpaseo/plugin";
import type { hostStatsRpc } from "../shared/stats";
import { isHiddenDisk, normalizeMountList, normalizeShownList } from "../shared/mounts";
import type { CgroupStatus, DiskUsage, HostSample, MemoryPressure, MemoryUsage } from "../shared/stats";
import { classifyEntry, kernelName, readBlockDevices, type BlockDevices } from "./block-devices";
import {
  NO_LIMITS,
  cgroupCpuPercent,
  findContainerCgroup,
  readCgroupCpuPressure,
  readCgroupCpuUsage,
  readCgroupLimits,
  readCgroupMemoryUsed,
  readContainerUptime,
  type CgroupLimits,
} from "./cgroup";
import { fsTypeAt, mergeListed, unescapeMountField, type DiskReading, type PathReading } from "./disks";

const execFileAsync = promisify(execFile);

const SAMPLE_INTERVAL_MS = 2000;
// Disk usage moves slowly; there is no point in asking the kernel every two seconds.
const DISK_INTERVAL_MS = 30_000;
// A path listed in the settings may sit on a network filesystem that no longer answers.
const LISTED_PATH_TIMEOUT_MS = 3000;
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
// Perflib counter IDs are fixed across every Windows display language:
// 510 = Network Interface, 264 = Bytes Received/sec, 506 = Bytes Sent/sec.
const PERFLIB_LOOKUP_SCRIPT =
  "[Console]::OutputEncoding=[Text.Encoding]::UTF8; " +
  "$c=(Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Perflib\\CurrentLanguage').Counter; " +
  "$m=@{}; for($i=0;$i -lt $c.Length-1;$i+=2){ if($c[$i] -in '510','264','506'){ $m[$c[$i]]=$c[$i+1] } }; " +
  "$m | ConvertTo-Json -Compress";

export interface CpuTimes {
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

/** The busy share of CPU time between two readings, 0-100. */
export function cpuTimesPercent(previous: CpuTimes, current: CpuTimes): number {
  const totalDelta = current.total - previous.total;
  const idleDelta = current.idle - previous.idle;
  return totalDelta > 0 ? Math.min(Math.max((1 - idleDelta / totalDelta) * 100, 0), 100) : 0;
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

interface DeviceMounts {
  device: string;
  fsType: string;
  /** In /proc/mounts order. */
  mounts: string[];
}

/**
 * Linux: filesystems backed by a block device in /proc/mounts, grouped by device. Pseudo and
 * memory-backed filesystems are not disks, and network mounts are skipped because statfs on a dead
 * server can hang. A device mounted more than once (bind mounts, btrfs subvolumes) is one disk.
 */
export function parseLocalMounts(raw: string): DeviceMounts[] {
  const byDevice = new Map<string, DeviceMounts>();
  for (const line of raw.split("\n")) {
    const [device, mount, fsType] = line.split(" ").map(unescapeMountField);
    if (!device || !mount || !fsType || IGNORED_DISK_FS.has(fsType)) continue;
    if (!device.startsWith("/dev/") && fsType !== "zfs") continue;
    const seen = byDevice.get(device);
    if (!seen) byDevice.set(device, { device, fsType, mounts: [mount] });
    else if (!seen.mounts.includes(mount)) seen.mounts.push(mount);
  }
  return [...byDevice.values()];
}

/** Shortest first, so the top of the device's tree leads its label. */
export function orderMounts(mounts: readonly string[]): string[] {
  return [...mounts].sort((a, b) => a.length - b.length || a.localeCompare(b));
}

/** Local disks; elsewhere, or when nothing qualifies (a container on overlayfs), the root filesystem alone. */
function readLocalMounts(procMounts: string): DeviceMounts[] {
  const devices = parseLocalMounts(procMounts);
  if (devices.length === 0) {
    // On macOS the root is always APFS (the Node versions Paseo runs on need macOS 11 or later), and
    // statfs reports the whole container: every volume in it, not just the system or data volume.
    return [{ device: "", fsType: process.platform === "darwin" ? "apfs" : "", mounts: ["/"] }];
  }
  return devices;
}

async function statOrNull(file: string): Promise<Stats | null> {
  return stat(file).catch(() => null);
}

/**
 * The device is labeled with the directories it is mounted on. Containers also bind-mount single
 * files from the host's disk (/etc/hosts, /etc/resolv.conf); those name the disk only when no
 * directory does.
 */
async function readDisk(
  { device, fsType, mounts: allMounts }: DeviceMounts,
  blockDevices: BlockDevices,
): Promise<DiskReading | null> {
  const stats = await Promise.all(allMounts.map(statOrNull));
  const mounts = orderMounts(allMounts.filter((_, index) => stats[index]?.isDirectory()));
  if (mounts.length === 0) mounts.push(...orderMounts(allMounts));
  const mount = mounts[0]!;
  try {
    const fs = await statfs(mount);
    if (fs.blocks === 0) return null;
    // Like df: used is everything not free, so blocks reserved for root count as neither.
    const totalBytes = fs.blocks * fs.bsize;
    return {
      mount,
      mounts,
      allMounts,
      device,
      fsType,
      totalBytes,
      usedBytes: totalBytes - fs.bfree * fs.bsize,
      availableBytes: fs.bavail * fs.bsize,
      pinned: false,
      dev: stats[allMounts.indexOf(mount)]?.dev ?? null,
      kernel: kernelName(device, blockDevices),
    };
  } catch {
    return null;
  }
}

/**
 * Reads the paths listed in the settings. Any of them may be on a network filesystem whose server
 * is gone, where stat and statfs never return: each read gets a deadline, a path still waiting
 * from an earlier round is skipped rather than asked again, and each failure is logged once.
 */
function createPathReader() {
  const waiting = new Set<string>();
  const warned = new Set<string>();
  const warnOnce = (target: string, reason: string) => {
    if (warned.has(target)) return;
    warned.add(target);
    console.warn(`[host-monitor] Leaving out ${target}: ${reason}`);
  };
  return async (target: string, procMounts: string): Promise<PathReading | null> => {
    if (waiting.has(target)) return null;
    waiting.add(target);
    const reading = Promise.all([stat(target), statfs(target)]).finally(() => waiting.delete(target));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), LISTED_PATH_TIMEOUT_MS);
    });
    try {
      const result = await Promise.race([reading, deadline]);
      if (result === "timeout") {
        warnOnce(target, `no answer within ${LISTED_PATH_TIMEOUT_MS / 1000} s`);
        return null;
      }
      const [stats, fs] = result;
      warned.delete(target);
      const totalBytes = fs.blocks * fs.bsize;
      return {
        path: target,
        dev: stats.dev,
        fsType: fsTypeAt(target, procMounts),
        totalBytes,
        usedBytes: totalBytes - fs.bfree * fs.bsize,
        availableBytes: fs.bavail * fs.bsize,
      };
    } catch (error) {
      warnOnce(target, error instanceof Error ? error.message : String(error));
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
}

async function readDisks(
  shown: readonly string[],
  readPath: ReturnType<typeof createPathReader>,
): Promise<DiskReading[]> {
  let procMounts = "";
  try {
    procMounts = readFileSync("/proc/mounts", "utf8");
  } catch {
    // Not Linux: fall back to the root filesystem.
  }
  // sysfs is only read when the settings list something to show.
  const blockDevices: BlockDevices = shown.length > 0 ? readBlockDevices() : new Map();
  const detected = await Promise.all(readLocalMounts(procMounts).map((mounts) => readDisk(mounts, blockDevices)));
  const entries = shown.map((entry) => classifyEntry(entry, blockDevices));
  const devices = entries.flatMap((entry) => (entry?.kind === "device" ? [blockDevices.get(entry.name)!] : []));
  const paths = await Promise.all(
    entries.flatMap((entry) => (entry?.kind === "path" ? [readPath(entry.path, procMounts)] : [])),
  );
  return mergeListed(
    detected.filter((disk): disk is DiskReading => disk !== null),
    devices,
    paths.filter((reading): reading is PathReading => reading !== null),
  );
}

export type HostStats = RpcOutput<typeof hostStatsRpc>;

interface CgroupCpuReading {
  dir: string;
  usageMicros: number;
}

function readCgroupCpu(limit: CgroupLimits["cpu"]): CgroupCpuReading | null {
  const usageMicros = limit ? readCgroupCpuUsage(limit.dir) : null;
  return limit && usageMicros !== null ? { dir: limit.dir, usageMicros } : null;
}

/** The container's memory against its limit; null without a memory limit. */
function readContainerMemory(limit: CgroupLimits["memory"]): MemoryUsage | null {
  const usedBytes = limit ? readCgroupMemoryUsed(limit.dir, limit.limitBytes) : null;
  if (!limit || usedBytes === null) return null;
  return { totalBytes: limit.limitBytes, usedBytes, cachedBytes: null, pressure: null };
}

export function startSampler(): {
  read(): Promise<HostStats>;
  /**
   * Leave out auto-detected disks mounted at one of the hidden paths; add the shown devices and
   * paths. Resolves once the disks have been read with them.
   */
  configureDisks(settings: { hidden: readonly string[]; shown: readonly string[] }): Promise<void>;
  stop(): void;
} {
  const isMac = process.platform === "darwin";
  const history: HostSample[] = [];
  const network: NetworkSource =
    process.platform === "win32" ? startWindowsNetwork() : { read: readProcNetwork, stop() {} };
  // Linux containers on cgroup v2 only. Limits are read on every tick, so a limit changed on a running
  // container takes effect at once.
  const cgroup = findContainerCgroup();
  const hostCpus = os.cpus().length;
  const readLimits = (): CgroupLimits =>
    cgroup === null ? NO_LIMITS : readCgroupLimits(cgroup, { cpus: hostCpus, memoryBytes: os.totalmem() });
  let previousCpu = readCpuTimes();
  let previousCgroupCpu = readCgroupCpu(readLimits().cpu);
  let previousAt = Date.now();
  let previousNet = network.read();
  let rates = { rx: 0, tx: 0 };
  let networkTotals: NetworkTotals | null =
    previousNet === null
      ? null
      : previousNet.kind === "totals"
        ? { rx: previousNet.rx, tx: previousNet.tx }
        : { rx: previousNet.rxTotal, tx: previousNet.txTotal };
  let disks: DiskReading[] = [];
  let diskRead: Promise<void> | null = null;
  let nextDiskRead: Promise<void> | null = null;
  let hiddenMounts: string[] = [];
  let shownDisks: string[] = [];
  const readPath = createPathReader();
  let macMemory: MemoryUsage | null = null;
  let macMemoryRead: Promise<void> | null = null;
  let memory = readMemory();
  // With a limit, the host's own memory, shown next to the container's.
  let hostMemory: MemoryUsage | null = null;
  // The limits behind the latest sample: the CPU limit when usage was measured against it, and
  // whether the memory figure is the container's.
  let cpuLimit: CgroupLimits["cpu"] = null;
  let memoryLimited = false;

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
    const limits = readLimits();
    const cpu = readCpuTimes();
    const cgroupCpu = readCgroupCpu(limits.cpu);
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
    const hostCpuPercent = cpuTimesPercent(previousCpu, cpu);
    if (isMac) void refreshMacMemory();
    const containerMemory = readContainerMemory(limits.memory);
    const machineMemory = macMemory ?? readMemory();
    memory = containerMemory ?? machineMemory;
    memoryLimited = containerMemory !== null;

    // With a CPU limit, the container's own CPU time against the cores it may use; the host's
    // /proc/stat would show every other tenant of the machine.
    const measuredInCgroup = cgroupCpu !== null && previousCgroupCpu?.dir === cgroupCpu.dir;
    cpuLimit = measuredInCgroup ? limits.cpu : null;
    const cpuPercent =
      measuredInCgroup && limits.cpu
        ? cgroupCpuPercent(cgroupCpu.usageMicros - previousCgroupCpu!.usageMicros, now - previousAt, limits.cpu.cores)
        : hostCpuPercent;
    const limited = cpuLimit !== null || memoryLimited;
    hostMemory = limited ? machineMemory : null;

    const sample: HostSample = {
      at: now,
      cpuPercent,
      memoryPercent: (memory.usedBytes / memory.totalBytes) * 100,
      rxBytesPerSec: rates.rx,
      txBytesPerSec: rates.tx,
      ...(hostMemory
        ? { hostCpuPercent, hostMemoryPercent: (hostMemory.usedBytes / hostMemory.totalBytes) * 100 }
        : {}),
    };
    history.push(sample);
    if (history.length > HISTORY_LENGTH) history.shift();

    previousCpu = cpu;
    previousCgroupCpu = cgroupCpu;
    previousNet = net;
    previousAt = now;
  };

  const refreshDisks = (): Promise<void> => {
    // A slow disk must not pile up reads behind it: at most one more read waits for this one.
    if (diskRead) {
      nextDiskRead ??= diskRead.then(() => {
        nextDiskRead = null;
        return refreshDisks();
      });
      return nextDiskRead;
    }
    diskRead = readDisks(shownDisks, readPath)
      .then((next) => {
        disks = next;
      })
      .catch(() => {})
      .finally(() => {
        diskRead = null;
      });
    return diskRead;
  };

  // On macOS the first sample waits for vm_stat, so the history does not open with os.freemem's figure.
  const firstSample = isMac ? refreshMacMemory().then(tick) : Promise.resolve(tick());
  void refreshDisks();
  const timer = setInterval(tick, SAMPLE_INTERVAL_MS);
  const diskTimer = setInterval(refreshDisks, DISK_INTERVAL_MS);

  return {
    async read() {
      await firstSample;
      const cpus = os.cpus();
      const [one = 0, five = 0, fifteen = 0] = os.loadavg();
      const current = history[history.length - 1];
      const cgroupStatus: CgroupStatus | null =
        cpuLimit || memoryLimited
          ? {
              cpuLimited: cpuLimit !== null,
              memoryLimited,
              cpuPressure: cpuLimit ? readCgroupCpuPressure(cpuLimit.dir) : null,
            }
          : null;
      return {
        hostname: os.hostname(),
        platform: `${os.type()} ${os.release()}`,
        uptimeSeconds: (cgroupStatus ? readContainerUptime() : null) ?? os.uptime(),
        // A quota can be a fraction of a core, such as 2.5; 100% CPU is the whole quota.
        cpuCount: cpuLimit ? Math.round(cpuLimit.cores * 100) / 100 : cpus.length,
        cpuModel: cpus[0]?.model ?? "unknown",
        // Node reports zeros on Windows, which would read as an idle host.
        loadAverage: process.platform === "win32" ? null : [one, five, fifteen],
        cgroup: cgroupStatus,
        host:
          cgroupStatus && hostMemory
            ? {
                cpuPercent: current?.hostCpuPercent ?? 0,
                cpuCount: cpus.length,
                memory: { totalBytes: hostMemory.totalBytes, usedBytes: hostMemory.usedBytes },
                loadAverage: [one, five, fifteen],
                uptimeSeconds: os.uptime(),
              }
            : null,
        memory,
        network: networkTotals
          ? { rxTotalBytes: networkTotals.rx, txTotalBytes: networkTotals.tx }
          : null,
        disks: disks
          // What the settings list is always shown; the hidden list only covers auto-detected disks.
          .filter((disk) => disk.pinned || !isHiddenDisk(disk.allMounts, hiddenMounts))
          .map(({ allMounts: _allMounts, pinned: _pinned, dev: _dev, kernel: _kernel, ...disk }) => disk),
        sampleIntervalMs: SAMPLE_INTERVAL_MS,
        current: current ?? {
          at: Date.now(),
          cpuPercent: 0,
          memoryPercent: 0,
          rxBytesPerSec: 0,
          txBytesPerSec: 0,
        },
        history: [...history],
      };
    },
    configureDisks({ hidden, shown }) {
      hiddenMounts = normalizeMountList(hidden);
      shownDisks = normalizeShownList(shown);
      return refreshDisks();
    },
    stop() {
      clearInterval(timer);
      clearInterval(diskTimer);
      network.stop();
    },
  };
}
