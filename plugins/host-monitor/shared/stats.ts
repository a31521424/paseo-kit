import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const sampleSchema = z.object({
  at: z.number(),
  cpuPercent: z.number(),
  memoryPercent: z.number(),
  rxBytesPerSec: z.number(),
  txBytesPerSec: z.number(),
  /** Average GPU utilization; null when the host has no readable GPU. */
  gpuPercent: z.number().nullable(),
  /** Share of total VRAM in use; null when the host has no readable GPU. */
  vramPercent: z.number().nullable(),
});

const diskSchema = z.object({
  mount: z.string(),
  device: z.string(),
  fsType: z.string(),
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

const gpuSchema = z.object({
  name: z.string(),
  utilizationPercent: z.number(),
  memoryUsedBytes: z.number(),
  memoryTotalBytes: z.number(),
});

export const hostStatsRpc = defineRpc({
  name: "host.stats",
  input: z.object({}),
  output: z.object({
    hostname: z.string(),
    platform: z.string(),
    uptimeSeconds: z.number(),
    cpuCount: z.number(),
    cpuModel: z.string(),
    /** Null on Windows, which has no load average. */
    loadAverage: z.tuple([z.number(), z.number(), z.number()]).nullable(),
    memory: memorySchema,
    /** One entry per readable GPU; empty when nvidia-smi is absent or produces nothing. */
    gpus: z.array(gpuSchema),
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
  input: z.object({}),
  output: z.object({}),
});

export type HostSample = z.infer<typeof sampleSchema>;
export type DiskUsage = z.infer<typeof diskSchema>;
export type MemoryUsage = z.infer<typeof memorySchema>;
export type GpuUsage = z.infer<typeof gpuSchema>;
export type MemoryPressure = NonNullable<MemoryUsage["pressure"]>;
