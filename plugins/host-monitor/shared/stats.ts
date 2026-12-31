import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const sampleSchema = z.object({
  at: z.number(),
  cpuPercent: z.number(),
  memoryPercent: z.number(),
  rxBytesPerSec: z.number(),
  txBytesPerSec: z.number(),
  /** With a cgroup limit: the whole machine's CPU and RAM, for the popover's host section. */
  hostCpuPercent: z.number().optional(),
  hostMemoryPercent: z.number().optional(),
});

const diskSchema = z.object({
  /** The first of `mounts`; for a listed device that is not mounted, its /dev path. */
  mount: z.string(),
  /**
   * Every directory the device is mounted on (bind mounts), shortest first; files mounted from it,
   * such as a container's /etc/hosts, only when it has no directory. Absent from older daemons.
   */
  mounts: z.array(z.string()).optional(),
  device: z.string(),
  fsType: z.string(),
  /** A block device listed by name in the settings: its kernel name, such as "nvme1n1". */
  name: z.string().optional(),
  /**
   * A listed device's whole size, when clearly larger than its filesystem (space left unallocated)
   * or when nothing on it is mounted.
   */
  capacityBytes: z.number().optional(),
  /** False for a listed device with no mounted filesystem: only its capacity is known. */
  mounted: z.boolean().optional(),
  totalBytes: z.number(),
  usedBytes: z.number(),
  /** Free space an unprivileged user can still write; excludes blocks reserved for root. */
  availableBytes: z.number(),
});

const memorySchema = z.object({
  totalBytes: z.number(),
  /** Memory in use and not reclaimable: what the RAM percentage shows. */
  usedBytes: z.number(),
  /** macOS: cached files the system can drop at once, counted as neither used nor free. */
  cachedBytes: z.number().nullable(),
  /** macOS: the kernel's memory pressure level; when present it, not the percentage, sets the color. */
  pressure: z.enum(["normal", "warning", "critical"]).nullable(),
});

const cgroupSchema = z.object({
  /** cpuCount is the container's CPU limit and the CPU percentage is usage against it. */
  cpuLimited: z.boolean(),
  /** The memory total is the container's memory limit and used is what the container uses. */
  memoryLimited: z.boolean(),
  /**
   * With a CPU limit: the share of time some task waited for CPU, as PSI averages over 10 s, 60 s and
   * 300 s in percent. It stands in for the host's load average. Null when the kernel lacks PSI.
   */
  cpuPressure: z.tuple([z.number(), z.number(), z.number()]).nullable(),
});

/** The whole machine, next to a container's limited figures. */
const hostSchema = z.object({
  /** From /proc/stat, every tenant of the machine included. */
  cpuPercent: z.number(),
  cpuCount: z.number(),
  /** Used is total minus MemAvailable, as without a limit. */
  memory: z.object({ totalBytes: z.number(), usedBytes: z.number() }),
  loadAverage: z.tuple([z.number(), z.number(), z.number()]),
  uptimeSeconds: z.number(),
});

export const hostStatsRpc = defineRpc({
  name: "host.stats",
  permissions: ["daemon.read"],
  input: z.object({}),
  output: z.object({
    hostname: z.string(),
    platform: z.string(),
    /** In a container with a CPU or memory limit, how long the container has run. */
    uptimeSeconds: z.number(),
    cpuCount: z.number(),
    cpuModel: z.string(),
    /** The host's load average, even in a container. Null on Windows, which has none. */
    loadAverage: z.tuple([z.number(), z.number(), z.number()]).nullable(),
    /**
     * Linux in a container (cgroup v2) with a CPU or memory limit: which figures describe the
     * container instead of the host. Null without a limit; absent from older daemons.
     */
    cgroup: cgroupSchema.nullable().optional(),
    /** With a cgroup limit: the machine the container runs on. Null without a limit; absent from older daemons. */
    host: hostSchema.nullable().optional(),
    memory: memorySchema,
    network: z
      .object({ rxTotalBytes: z.number(), txTotalBytes: z.number() })
      .nullable(),
    disks: z.array(diskSchema),
    sampleIntervalMs: z.number(),
    current: sampleSchema,
    history: z.array(sampleSchema),
  }),
});

/** Answers at once; the app times the plugin RPC round trip to this host. */
export const hostPingRpc = defineRpc({
  name: "host.ping",
  permissions: ["daemon.read"],
  input: z.object({}),
  output: z.object({}),
});

export type HostSample = z.infer<typeof sampleSchema>;
export type DiskUsage = z.infer<typeof diskSchema>;
export type MemoryUsage = z.infer<typeof memorySchema>;
export type CgroupStatus = z.infer<typeof cgroupSchema>;
export type HostMachine = z.infer<typeof hostSchema>;
export type MemoryPressure = NonNullable<MemoryUsage["pressure"]>;
