import { readFileSync, readlinkSync } from "node:fs";
import path from "node:path";

// Linux in a container (Docker, Kubernetes, devcontainers): the node's /proc/stat, /proc/meminfo and
// load average describe the whole machine, while the container may only use part of it. cgroup v2
// exposes the limits and the usage counted against them.

const CGROUP_ROOT = "/sys/fs/cgroup";
// USER_HZ, the unit of the times in /proc/<pid>/stat: 100 on every architecture Node supports.
const CLOCK_TICKS_PER_SECOND = 100;
// The cgroup namespace the machine boots in: the kernel gives it a fixed inode (PROC_CGROUP_INIT_INO).
const HOST_CGROUP_NAMESPACE = "cgroup:[4026531835]";
// Files Docker and Podman leave in every container.
const CONTAINER_MARKERS = ["/.dockerenv", "/run/.containerenv"];

/** File contents, or null when the file cannot be read. Tests pass a fake. */
export type ReadText = (file: string) => string | null;

const readText: ReadText = (file) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

const readLink: ReadText = (file) => {
  try {
    return readlinkSync(file);
  } catch {
    return null;
  }
};

export interface CgroupLimits {
  /** Cores the container may use, and the cgroup whose cpu.stat counts usage against them. */
  cpu: { dir: string; cores: number } | null;
  /** The memory limit, and the cgroup whose memory.current counts against it. */
  memory: { dir: string; limitBytes: number } | null;
}

export const NO_LIMITS: CgroupLimits = { cpu: null, memory: null };

/**
 * The unified-hierarchy path of this process ("0::/path" in /proc/self/cgroup), or null without one.
 * In a container with its own cgroup namespace it is "/". A path with ".." lies outside the tree
 * this process can see, so it has no usable limits.
 */
export function parseCgroupPath(text: string): string | null {
  const line = text.split("\n").find((entry) => entry.startsWith("0::"));
  const cgroup = line?.slice(3).trim();
  if (!cgroup?.startsWith("/") || cgroup.split("/").includes("..")) return null;
  return cgroup;
}

/** "/a/b" -> ["/a/b", "/a", "/"]: a parent's limit binds every cgroup below it. */
export function cgroupLineage(cgroup: string): string[] {
  const lineage = [cgroup];
  while (lineage[lineage.length - 1] !== "/") lineage.push(path.posix.dirname(lineage[lineage.length - 1]!));
  return lineage;
}

/** cpu.max "$QUOTA $PERIOD" in cores, e.g. "250000 100000" is 2.5; null for "max", no limit. */
export function parseCpuMax(text: string): number | null {
  const [quota, period] = text.trim().split(/\s+/).map(Number);
  return quota !== undefined && period !== undefined && quota > 0 && period > 0 ? quota / period : null;
}

/** The number of CPUs in a cpuset list such as "0-3,8,10-11" (7); null when empty or malformed. */
export function parseCpuList(text: string): number | null {
  let count = 0;
  for (const part of text.trim().split(",")) {
    const range = /^(\d+)(?:-(\d+))?$/.exec(part);
    if (!range) return null;
    count += range[2] === undefined ? 1 : Number(range[2]) - Number(range[1]) + 1;
  }
  return count > 0 ? count : null;
}

/** memory.max in bytes; null for "max", no limit. */
export function parseMemoryMax(text: string): number | null {
  const bytes = Number(text.trim());
  return Number.isFinite(bytes) && bytes > 0 ? bytes : null;
}

/** Flat keyed files such as cpu.stat and memory.stat: one "key value" pair per line. */
export function parseKeyedValues(text: string): Map<string, number> {
  const values = new Map<string, number>();
  for (const line of text.split("\n")) {
    const [key, value] = line.trim().split(/\s+/);
    if (key && value !== undefined && Number.isFinite(Number(value))) values.set(key, Number(value));
  }
  return values;
}

/** The "some" averages over 10 s, 60 s and 300 s of a PSI file such as cpu.pressure, in percent. */
export function parsePressure(text: string): [number, number, number] | null {
  const line = text.split("\n").find((entry) => entry.startsWith("some "));
  if (!line) return null;
  const average = (window: string) => Number(new RegExp(`\\bavg${window}=([\\d.]+)`).exec(line)?.[1]);
  const averages: [number, number, number] = [average("10"), average("60"), average("300")];
  return averages.every(Number.isFinite) ? averages : null;
}

/** Seconds after boot at which a process started: field 22 of /proc/<pid>/stat. */
export function parseStartTime(stat: string): number | null {
  // Field 2, the command name, sits in parentheses and may itself contain spaces and parentheses.
  const nameEnd = stat.lastIndexOf(")");
  if (nameEnd < 0) return null;
  // Fields from 3 (state) on follow the name, so field 22 is the 20th of them.
  const ticks = Number(stat.slice(nameEnd + 2).split(" ")[19]);
  return Number.isFinite(ticks) ? ticks / CLOCK_TICKS_PER_SECOND : null;
}

/** Usage over a sampling interval as a share of the cores the container may use, 0-100. */
export function cgroupCpuPercent(usageDeltaMicros: number, elapsedMs: number, cores: number): number {
  if (elapsedMs <= 0 || cores <= 0) return 0;
  return Math.min(Math.max((usageDeltaMicros / (elapsedMs * 1000 * cores)) * 100, 0), 100);
}

/**
 * Whether this process, in the given cgroup, runs in a container. A limit alone does not say so: a
 * systemd service can have one (MemoryMax, CPUQuota) and still belong to the machine. On cgroup v2
 * container runtimes give each container a cgroup namespace of its own, unless told to share the
 * host's (`docker run --cgroupns=host`, privileged Kubernetes pods), which the other checks cover.
 */
export function isContainer(cgroup: string, read: ReadText = readText, link: ReadText = readLink): boolean {
  const namespace = link("/proc/self/ns/cgroup");
  if (namespace !== null && namespace !== HOST_CGROUP_NAMESPACE) return true;
  // "/kubepods.slice/..." or "/kubepods/...", under a parent such as "/kubelet.slice" on some nodes.
  if (cgroup.split("/").some((name) => /^(kubelet-)?kubepods\b/.test(name))) return true;
  return CONTAINER_MARKERS.some((file) => read(file) !== null);
}

/**
 * The cgroup of the container this process runs in, when /sys/fs/cgroup is the cgroup v2 hierarchy
 * (cgroup.controllers exists only there); null outside a container, on other systems and on cgroup v1.
 */
export function findContainerCgroup(read: ReadText = readText, link: ReadText = readLink): string | null {
  if (process.platform !== "linux" || read(path.posix.join(CGROUP_ROOT, "cgroup.controllers")) === null) {
    return null;
  }
  const self = read("/proc/self/cgroup");
  const cgroup = self === null ? null : parseCgroupPath(self);
  return cgroup !== null && isContainer(cgroup, read, link) ? cgroup : null;
}

/**
 * The tightest CPU and memory limits over this process's cgroup and its parents, each with the cgroup
 * that sets it. A limit no smaller than the host is no limit, so an unlimited container keeps the
 * host figures. Cores are the CPU quota (cpu.max) or the CPUs the container is pinned to
 * (cpuset.cpus.effective), whichever is fewer.
 */
export function readCgroupLimits(
  cgroup: string,
  host: { cpus: number; memoryBytes: number },
  read: ReadText = readText,
): CgroupLimits {
  const file = (dir: string, name: string) => read(path.posix.join(CGROUP_ROOT, dir, name));
  let cpu: CgroupLimits["cpu"] = null;
  let memory: CgroupLimits["memory"] = null;
  const pinned = parseCpuList(file(cgroup, "cpuset.cpus.effective") ?? "");
  if (pinned !== null && pinned < host.cpus) cpu = { dir: cgroup, cores: pinned };
  for (const dir of cgroupLineage(cgroup)) {
    const cores = parseCpuMax(file(dir, "cpu.max") ?? "");
    if (cores !== null && cores < (cpu?.cores ?? host.cpus)) cpu = { dir, cores };
    const limitBytes = parseMemoryMax(file(dir, "memory.max") ?? "");
    if (limitBytes !== null && limitBytes < (memory?.limitBytes ?? host.memoryBytes)) memory = { dir, limitBytes };
  }
  return { cpu, memory };
}

/** CPU time the cgroup has used, in microseconds (usage_usec in cpu.stat). */
export function readCgroupCpuUsage(dir: string, read: ReadText = readText): number | null {
  const stat = read(path.posix.join(CGROUP_ROOT, dir, "cpu.stat"));
  return stat === null ? null : (parseKeyedValues(stat).get("usage_usec") ?? null);
}

/**
 * Memory the cgroup uses that the kernel cannot simply drop: memory.current minus the page cache
 * (active_file and inactive_file in memory.stat), like MemAvailable on the host. tmpfs and shared
 * memory stay counted as used, since without swap they cannot be reclaimed.
 */
export function readCgroupMemoryUsed(
  dir: string,
  limitBytes: number,
  read: ReadText = readText,
): number | null {
  const current = Number(read(path.posix.join(CGROUP_ROOT, dir, "memory.current"))?.trim() ?? Number.NaN);
  const stat = parseKeyedValues(read(path.posix.join(CGROUP_ROOT, dir, "memory.stat")) ?? "");
  if (!Number.isFinite(current)) return null;
  const pageCache = (stat.get("active_file") ?? 0) + (stat.get("inactive_file") ?? 0);
  return Math.min(Math.max(current - pageCache, 0), limitBytes);
}

/** PSI for the cgroup's CPU; null when the kernel does not track pressure. */
export function readCgroupCpuPressure(dir: string, read: ReadText = readText): [number, number, number] | null {
  const pressure = read(path.posix.join(CGROUP_ROOT, dir, "cpu.pressure"));
  return pressure === null ? null : parsePressure(pressure);
}

/**
 * Seconds since the container started: the age of PID 1, which in a container with its own PID
 * namespace is the container's first process. Without one it is the host's init, so the result
 * stays close to the host's uptime. Null when /proc hides PID 1.
 */
export function readContainerUptime(read: ReadText = readText): number | null {
  const uptime = Number(read("/proc/uptime")?.split(" ")[0] ?? Number.NaN);
  const stat = read("/proc/1/stat");
  const startedAt = stat === null ? null : parseStartTime(stat);
  if (!Number.isFinite(uptime) || startedAt === null || startedAt > uptime) return null;
  return uptime - startedAt;
}
