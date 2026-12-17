import { appendFile, mkdir, readdir, readFile, stat, truncate, unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DEFAULT_RECORDING, type RecordingValues } from "../shared/recording";
import type { MetricKey } from "../shared/settings";
import { sumGpuMemory, type DiskUsage, type GpuUsage, type HostSample, type MemoryUsage } from "../shared/stats";

const MIB = 1024 * 1024;
// "-2" and so on: a second file of the same day, see `openFile`.
const LOG_FILE = /^host-(\d{4}-\d{2}-\d{2})(?:-\d+)?\.csv$/;

export interface Reading {
  sample: HostSample;
  memory: MemoryUsage;
  gpus: readonly GpuUsage[];
  disks: readonly DiskUsage[];
  /** False where the host reports no network totals, so its zero speed is no reading. */
  hasNetwork: boolean;
}

const mib = (bytes: number | undefined) => (bytes === undefined ? null : bytes / MIB);
const diskSum = (disks: readonly DiskUsage[], key: "usedBytes" | "totalBytes") =>
  disks.length > 0 ? mib(disks.reduce((sum, disk) => sum + disk[key], 0)) : null;

/** Name, metric it belongs to, value (null: unknown) and decimals of each column after the time. */
const COLUMNS: readonly [string, MetricKey, (reading: Reading) => number | null, number][] = [
  ["cpu_percent", "cpu", (r) => r.sample.cpuPercent, 1],
  ["ram_used_mib", "memory", (r) => mib(r.memory.usedBytes), 0],
  ["ram_total_mib", "memory", (r) => mib(r.memory.totalBytes), 0],
  ["disk_used_mib", "disk", (r) => diskSum(r.disks, "usedBytes"), 0],
  ["disk_total_mib", "disk", (r) => diskSum(r.disks, "totalBytes"), 0],
  ["net_down_bytes_per_s", "network", (r) => (r.hasNetwork ? r.sample.rxBytesPerSec : null), 0],
  ["net_up_bytes_per_s", "network", (r) => (r.hasNetwork ? r.sample.txBytesPerSec : null), 0],
  ["cpu_temp_c", "cpuTemp", (r) => r.sample.cpuTemperatureCelsius, 0],
  ["gpu_percent", "gpu", (r) => r.sample.gpuPercent, 0],
  ["gpu_temp_c", "gpuTemp", (r) => r.sample.gpuTemperatureCelsius, 0],
  ["vram_used_mib", "vram", (r) => mib(sumGpuMemory(r.gpus)?.usedBytes), 0],
  ["vram_total_mib", "vram", (r) => mib(sumGpuMemory(r.gpus)?.totalBytes), 0],
  ["gpu_watts", "gpuPower", (r) => r.sample.gpuWatts, 1],
];
export const HEADER = `${["time", ...COLUMNS.map(([name]) => name)].join(",")}\n`;

/** Local time with its UTC offset, like 2026-12-16T14:03:22+01:00, so a row matches a job's own log. */
export function localTimestamp(at: number): string {
  const date = new Date(at);
  const offset = -date.getTimezoneOffset();
  const shifted = new Date(at + offset * 60_000).toISOString().slice(0, 19);
  const pad = (n: number) => String(Math.floor(n)).padStart(2, "0");
  return `${shifted}${offset < 0 ? "-" : "+"}${pad(Math.abs(offset) / 60)}:${pad(Math.abs(offset) % 60)}`;
}

/**
 * The columns are always the same, so a changed choice of metrics does not break the file in the
 * middle of the day. An excluded metric and an unknown reading are empty fields, not zero.
 */
export function csvRow(reading: Reading, excluded: readonly MetricKey[] = []): string {
  const fields = COLUMNS.map(([, metric, read, digits]) =>
    excluded.includes(metric) ? "" : (read(reading)?.toFixed(digits) ?? ""),
  );
  return `${[localTimestamp(reading.sample.at), ...fields].join(",")}\n`;
}

export function defaultLogDir(): string {
  return path.join(process.env.PASEO_HOME || path.join(os.homedir(), ".paseo"), "host-monitor");
}

/** Deletes this log's own files older than `keepDays`; anything else in the folder stays. */
async function removeOldFiles(dir: string, now: number, keepDays: number): Promise<void> {
  // Calendar days, not 24 h each: the clock change must not cost a day.
  const first = new Date(now);
  first.setDate(first.getDate() - (keepDays - 1));
  const oldest = localTimestamp(first.getTime()).slice(0, 10);
  for (const name of await readdir(dir)) {
    const day = LOG_FILE.exec(name)?.[1];
    if (day && day < oldest) await unlink(path.join(dir, name)).catch(() => {});
  }
}

/**
 * The day's file to append to. A row that a crash or a full disk left unfinished is cut off, so the
 * next one starts on its own line. A file with other columns, from before a plugin update, is left
 * as it is, and the day goes on in a file with a number.
 */
async function openFile(dir: string, day: string): Promise<string> {
  for (let part = 1; ; part++) {
    const file = path.join(dir, `host-${day}${part > 1 ? `-${part}` : ""}.csv`);
    const content = await readFile(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!content) return file;
    const end = content.lastIndexOf("\n") + 1;
    if (end > 0 && !content.subarray(0, end).toString("utf8").startsWith(HEADER)) continue;
    if (end < content.length) await truncate(file, end);
    return file;
  }
}

/** Appends readings to one CSV file per day, while the settings have recording on. */
export function createHistoryLog(dir = defaultLogDir()) {
  let settings = DEFAULT_RECORDING;
  // The file in use and its day; empty makes the next write clean up and look for the file again.
  let currentDay = "";
  let file = "";
  let failed = false;
  let writing: Promise<void> | null = null;

  const append = async (reading: Reading, { keepDays, excluded }: RecordingValues) => {
    const day = localTimestamp(reading.sample.at).slice(0, 10);
    if (day !== currentDay) {
      currentDay = day;
      await mkdir(dir, { recursive: true });
      await removeOldFiles(dir, reading.sample.at, keepDays);
      file = await openFile(dir, day);
    }
    // Someone may delete the folder while it is in use.
    await mkdir(dir, { recursive: true });
    const size = await stat(file).then((info) => info.size, () => 0);
    await appendFile(file, (size === 0 ? HEADER : "") + csvRow(reading, excluded));
  };

  return {
    /** Takes effect with the next reading, a shorter `keepDays` included. */
    configure(next: RecordingValues): void {
      settings = next;
      currentDay = "";
    },
    /** Never rejects: a full disk must not stop the sidebar. Skips a row while the last one is still being written. */
    write(reading: Reading): Promise<void> {
      if (!settings.enabled) return Promise.resolve();
      writing ??= append(reading, settings)
        .then(
          () => {
            failed = false;
          },
          (error: unknown) => {
            // Once per outage, not every two seconds.
            if (!failed) console.error("[host-monitor] Cannot write the recording", error);
            failed = true;
            // The next write checks the file for a partial row.
            currentDay = "";
          },
        )
        .finally(() => {
          writing = null;
        });
      return writing;
    },
  };
}
