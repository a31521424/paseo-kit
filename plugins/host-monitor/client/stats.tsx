import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { View, type ViewStyle } from "react-native";
import {
  hostStatsRpc,
  type DiskUsage,
  type GpuUsage,
  type HostSample,
  type MemoryPressure,
  type MemoryUsage,
} from "../shared/stats";

const REFRESH_MS = 2000;

export function useHostStats() {
  const getStats = useRpc(hostStatsRpc);
  return useQuery({
    queryKey: ["host-stats"],
    queryFn: () => getStats({}),
    refetchInterval: REFRESH_MS,
  });
}

/** How hot a resource runs; anything but normal gets a status color. */
export type Severity = MemoryPressure;

export function percentSeverity(percent: number): Severity {
  if (percent >= 90) return "critical";
  if (percent >= 70) return "warning";
  return "normal";
}

/** Muted until a resource runs hot, like the built-in usage summary. */
export function severityColor(theme: PluginTheme, severity: Severity): string {
  if (severity === "critical") return theme.colors.statusDanger;
  if (severity === "warning") return theme.colors.statusWarning;
  return theme.colors.foregroundMuted;
}

export function loadColor(theme: PluginTheme, percent: number): string {
  return severityColor(theme, percentSeverity(percent));
}

export function memoryPercent(memory: Pick<MemoryUsage, "usedBytes" | "totalBytes">): number {
  return memory.totalBytes > 0 ? (memory.usedBytes / memory.totalBytes) * 100 : 0;
}

/**
 * macOS reports memory pressure, which is what decides whether the Mac is short of memory: it can
 * run at high usage with no pressure at all. Elsewhere the percentage stands in for it.
 */
export function memorySeverity(memory: MemoryUsage): Severity {
  return memory.pressure ?? percentSeverity(memoryPercent(memory));
}

/** Like df: the share of the space a user can fill, so a disk at 100% really has no room left. */
export function diskPercent(disk: Pick<DiskUsage, "usedBytes" | "availableBytes">): number {
  const usable = disk.usedBytes + disk.availableBytes;
  return usable > 0 ? (disk.usedBytes / usable) * 100 : 0;
}

/** All disks added together, as one figure for the sidebar. */
export function sumDisks(disks: readonly DiskUsage[]) {
  const sum = { totalBytes: 0, usedBytes: 0, availableBytes: 0 };
  for (const disk of disks) {
    sum.totalBytes += disk.totalBytes;
    sum.usedBytes += disk.usedBytes;
    sum.availableBytes += disk.availableBytes;
  }
  return { ...sum, percent: diskPercent(sum) };
}

/** Average utilization across the GPUs; null when the host has none. */
export function gpuPercentOf(gpus: readonly GpuUsage[]): number | null {
  if (gpus.length === 0) return null;
  let sum = 0;
  for (const gpu of gpus) sum += gpu.utilizationPercent;
  return sum / gpus.length;
}

/** All GPUs' VRAM added together, as one figure for the popover and the combined metric. */
export function sumVram(gpus: readonly GpuUsage[]) {
  let usedBytes = 0;
  let totalBytes = 0;
  for (const gpu of gpus) {
    usedBytes += gpu.memoryUsedBytes;
    totalBytes += gpu.memoryTotalBytes;
  }
  return { usedBytes, totalBytes, percent: totalBytes > 0 ? (usedBytes / totalBytes) * 100 : 0 };
}

/** RAM and VRAM added together, as one memory percentage. */
export function combinedMemoryPercent(
  memory: Pick<MemoryUsage, "usedBytes" | "totalBytes">,
  gpus: readonly GpuUsage[],
): number {
  const vram = sumVram(gpus);
  const total = memory.totalBytes + vram.totalBytes;
  return total > 0 ? ((memory.usedBytes + vram.usedBytes) / total) * 100 : 0;
}

/** CPU and GPU utilization averaged into one compute percentage. */
export function combinedComputePercent(cpuPercent: number, gpuPercent: number | null): number {
  return gpuPercent === null ? cpuPercent : (cpuPercent + gpuPercent) / 2;
}

export function scaleToPeak(samples: readonly HostSample[], pick: (s: HostSample) => number) {
  const peak = Math.max(1, ...samples.map(pick));
  return samples.map((sample) => (pick(sample) / peak) * 100);
}

// A load above zero always shows a sliver, so a nearly idle meter is not mistaken for an empty one.
const MIN_FILL_WIDTH = 2;

/** A horizontal bar filled to `percent`, colored by load unless `severity` is given. Size it with `style`. */
export function Meter({
  theme,
  percent,
  severity,
  height,
  style,
}: {
  theme: PluginTheme;
  percent: number;
  severity?: Severity;
  height: number;
  style?: ViewStyle;
}) {
  return (
    <View
      style={[
        {
          height,
          borderRadius: height / 2,
          // The outline keeps an empty meter visible on surfaces close to the track color.
          borderWidth: 1,
          borderColor: theme.colors.border,
          overflow: "hidden",
          backgroundColor: theme.colors.surface2,
        },
        style,
      ]}
    >
      <View
        style={{
          height: "100%",
          width: `${Math.min(Math.max(percent, 0), 100)}%`,
          minWidth: percent > 0 ? MIN_FILL_WIDTH : 0,
          backgroundColor: severityColor(theme, severity ?? percentSeverity(percent)),
        }}
      />
    </View>
  );
}

interface SparklineProps {
  /** Values on a 0-100 scale, oldest first; null leaves a gap. */
  values: readonly (number | null)[];
  color: string;
  height: number;
}

export function Sparkline({ values, color, height }: SparklineProps) {
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-end", height, gap: 1 }}>
      {values.map((value, index) => (
        <View
          key={index}
          style={{
            flex: 1,
            height: value === null ? 0 : Math.max(1, (Math.min(value, 100) / 100) * height),
            backgroundColor: color,
            opacity: 0.6,
          }}
        />
      ))}
    </View>
  );
}
