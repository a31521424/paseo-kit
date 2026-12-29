import type { PluginTheme, RpcOutput } from "@getpaseo/plugin";
import {
  useSettings,
  type PluginPopoverProps,
  type PluginScreenProps,
  type PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/react-native";
import { useCallback, useState } from "react";
import {
  Pressable,
  Text,
  View,
  type LayoutChangeEvent,
  type PressableStateCallbackType,
} from "react-native";
import type { hostStatsRpc } from "../shared/stats";
import { settingsDefinition } from "../shared/settings";
import { formatBytes, formatCompactRate, formatPercent, formatRate, formatUptime } from "./format";
import {
  Meter,
  Sparkline,
  combinedComputePercent,
  combinedMemoryPercent,
  diskPercent,
  gpuPercentOf,
  loadColor,
  memoryPercent,
  memorySeverity,
  percentSeverity,
  scaleToPeak,
  severityColor,
  sumDisks,
  sumVram,
  useHostStats,
  type Severity,
} from "./stats";

// Geometry follows the built-in usage summary in the same footer.
const ICON_SIZE = 14;
const FONT_SIZE = 12;
const ICON_GAP = 6;
const METRIC_GAP = 10;
const MIN_METER_WIDTH = 16;
const METER_GAP = 4;
const METER_HEIGHT = 6;
// Between the download and upload numbers that share one icon.
const PAIR_SEPARATOR = "/";
const PAIR_SEPARATOR_WIDTH = 8;

type HostStats = RpcOutput<typeof hostStatsRpc>;

type MetricKey = "cpu" | "memory" | "gpu" | "disk" | "network";

/** Which metrics fit, and whether the percentages get meters. */
interface LineLayout {
  shown: readonly Metric[];
  meters: boolean;
}

interface Metric {
  key: MetricKey;
  icon: string;
  /** One number, or two (download and upload) sharing the icon. */
  texts: readonly string[];
  percent?: number;
  /** Sets the color of a metric with a percent. */
  severity?: Severity;
}

// On a narrow sidebar, network goes first, then disk, then GPU; CPU and RAM always stay.
const DROP_ORDER: readonly MetricKey[] = ["network", "disk", "gpu"];

/** What the sidebar line and the popover show; every metric switch defaults to on. */
interface DisplayOptions {
  cpu: boolean;
  gpu: boolean;
  memory: boolean;
  vram: boolean;
  disk: boolean;
  network: boolean;
  combine: boolean;
}

/** Switches default to on and combine to off; while settings load, nothing is hidden. */
function useDisplayOptions(): DisplayOptions {
  const settings = useSettings(settingsDefinition);
  const values = settings.status === "ready" ? settings.values : null;
  return {
    cpu: values?.showCpu ?? true,
    gpu: values?.showGpu ?? true,
    memory: values?.showMemory ?? true,
    vram: values?.showVram ?? true,
    disk: values?.showDisk ?? true,
    network: values?.showNetwork ?? true,
    combine: values?.combineMetrics ?? false,
  };
}

function metricsOf(stats: HostStats, vis: DisplayOptions): Metric[] {
  const { current, memory, network, disks, gpus } = stats;
  const ram = memoryPercent(memory);
  const gpu = gpuPercentOf(gpus);
  const metrics: Metric[] = [];
  if (vis.combine && gpu !== null) {
    // One Compute figure and one Memory figure stand in for the four separate ones; each follows
    // its primary metric's switch.
    if (vis.cpu) {
      const compute = combinedComputePercent(current.cpuPercent, gpu);
      metrics.push({
        key: "cpu",
        icon: "Gauge",
        texts: [formatPercent(compute)],
        percent: compute,
        severity: percentSeverity(compute),
      });
    }
    if (vis.memory) {
      const combined = combinedMemoryPercent(memory, gpus);
      metrics.push({
        key: "memory",
        icon: "MemoryStick",
        texts: [formatPercent(combined)],
        percent: combined,
        severity: percentSeverity(combined),
      });
    }
  } else {
    if (vis.cpu) {
      metrics.push({
        key: "cpu",
        icon: "Cpu",
        texts: [formatPercent(current.cpuPercent)],
        percent: current.cpuPercent,
        severity: percentSeverity(current.cpuPercent),
      });
    }
    if (vis.memory) {
      metrics.push({
        key: "memory",
        icon: "MemoryStick",
        texts: [formatPercent(ram)],
        percent: ram,
        severity: memorySeverity(memory),
      });
    }
    if (gpu !== null && vis.gpu) {
      metrics.push({
        key: "gpu",
        icon: "Gauge",
        texts: [formatPercent(gpu)],
        percent: gpu,
        severity: percentSeverity(gpu),
      });
    }
  }
  if (disks.length > 0 && vis.disk) {
    const { percent } = sumDisks(disks);
    metrics.push({
      key: "disk",
      icon: "HardDrive",
      texts: [formatPercent(percent)],
      percent,
      severity: percentSeverity(percent),
    });
  }
  if (network && vis.network) {
    metrics.push({
      key: "network",
      icon: "ArrowDownUp",
      texts: [formatCompactRate(current.rxBytesPerSec), formatCompactRate(current.txBytesPerSec)],
    });
  }
  return metrics;
}

// The widest text a slot can hold: rounded percents top out at 100%, compact rates at 4 characters.
const SLOT_TEMPLATES = ["100%", "888K", "8.8M"];
// Used until the templates are measured.
const ESTIMATED_SLOT_WIDTH = FONT_SIZE * 2.6;
const TEXT_GAP = 4;

function MetricLine({
  theme,
  layout,
  slotWidth,
}: {
  theme: PluginTheme;
  layout: LineLayout;
  slotWidth: number;
}) {
  return layout.shown.map((metric, index) => {
    const metered = layout.meters && metric.percent !== undefined;
    const valueColor =
      metric.severity !== undefined && metric.severity !== "normal"
        ? severityColor(theme, metric.severity)
        : theme.colors.foreground;
    const textStyle = { color: valueColor, fontSize: FONT_SIZE, fontVariant: ["tabular-nums" as const] };
    const [first, second] = metric.texts;
    return (
      <View
        key={metric.key}
        style={{
          flexDirection: "row",
          alignItems: "center",
          marginLeft: index === 0 ? 0 : METRIC_GAP,
          // Meter slots share the leftover width, so the line fills the row.
          flexGrow: metered ? 1 : 0,
          flexShrink: metered ? 1 : 0,
        }}
      >
        <Icon name={metric.icon} size={ICON_SIZE} color={theme.colors.foregroundMuted} />
        {metered ? (
          <Meter
            theme={theme}
            percent={metric.percent ?? 0}
            severity={metric.severity}
            height={METER_HEIGHT}
            style={{ flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: MIN_METER_WIDTH, marginLeft: ICON_GAP }}
          />
        ) : null}
        {/* Fixed slots: changing digits never move anything around them. A lone number sits
            right-aligned; a pair hugs the separator between them. */}
        <Text
          numberOfLines={1}
          style={[textStyle, { width: slotWidth, marginLeft: metered ? METER_GAP : TEXT_GAP, textAlign: "right" }]}
        >
          {first}
        </Text>
        {second !== undefined ? (
          <>
            <Text
              style={{
                width: PAIR_SEPARATOR_WIDTH,
                textAlign: "center",
                color: theme.colors.foregroundMuted,
                fontSize: FONT_SIZE,
              }}
            >
              {PAIR_SEPARATOR}
            </Text>
            <Text numberOfLines={1} style={[textStyle, { width: slotWidth, textAlign: "left" }]}>
              {second}
            </Text>
          </>
        ) : null}
      </View>
    );
  });
}

/** Width of a meterless line; depends only on fixed sizes, never on values. */
function lineWidth(metrics: readonly Metric[], slotWidth: number): number {
  let width = Math.max(metrics.length - 1, 0) * METRIC_GAP;
  for (const { texts } of metrics) {
    width += ICON_SIZE + TEXT_GAP + texts.length * slotWidth + (texts.length - 1) * PAIR_SEPARATOR_WIDTH;
  }
  return width;
}

/** Meters when everything fits, else plain numbers; when neither fits, drop a metric and retry. */
function chooseLayout(available: number | null, metrics: readonly Metric[], slotWidth: number): LineLayout {
  let shown = metrics;
  if (available === null) return { shown, meters: false };
  for (const drop of [...DROP_ORDER, null]) {
    const plain = lineWidth(shown, slotWidth);
    const meterCount = shown.filter((m) => m.percent !== undefined).length;
    if (plain + meterCount * (ICON_GAP + MIN_METER_WIDTH + METER_GAP - TEXT_GAP) <= available) {
      return { shown, meters: true };
    }
    if (plain <= available || drop === null) return { shown, meters: false };
    shown = shown.filter((m) => m.key !== drop);
  }
  return { shown, meters: false };
}

export function triggerStyle(theme: PluginTheme) {
  return ({ hovered }: PressableStateCallbackType & { hovered?: boolean }) => ({
    width: "100%" as const,
    flexDirection: "row" as const,
    alignItems: "center" as const,
    overflow: "hidden" as const,
    minHeight: 28,
    paddingVertical: 4,
    paddingHorizontal: 8,
    borderRadius: 8,
    backgroundColor: hovered ? theme.colors.surface2 : undefined,
  });
}

function describe(stats: HostStats, vis: DisplayOptions): string {
  const { current, memory, network, disks, gpus } = stats;
  const gpu = gpuPercentOf(gpus);
  const parts: string[] = [];
  if (vis.combine && gpu !== null) {
    if (vis.cpu) parts.push(`compute ${formatPercent(combinedComputePercent(current.cpuPercent, gpu))}`);
    if (vis.memory) parts.push(`memory ${formatPercent(combinedMemoryPercent(memory, gpus))}`);
  } else {
    if (vis.cpu) parts.push(`CPU ${formatPercent(current.cpuPercent)}`);
    if (vis.memory) parts.push(`memory ${formatPercent(memoryPercent(memory))}`);
    if (gpu !== null && vis.gpu) parts.push(`GPU ${formatPercent(gpu)}`);
  }
  if (memory.pressure) parts.push(`memory pressure ${memory.pressure}`);
  if (disks.length > 0 && vis.disk) parts.push(`disk ${formatPercent(sumDisks(disks).percent)}`);
  if (network && vis.network) {
    parts.push(
      `download ${formatRate(current.rxBytesPerSec)}`,
      `upload ${formatRate(current.txBytesPerSec)}`,
    );
  }
  return `Host status: ${parts.join(", ")}`;
}

function layoutWidth(event: LayoutChangeEvent): number {
  return event.nativeEvent.layout.width;
}

export function HostStatusItem({ theme, openPopover }: PluginSidebarItemProps) {
  const { data } = useHostStats();
  const vis = useDisplayOptions();
  const [available, setAvailable] = useState<number | null>(null);
  const [measuredSlot, setMeasuredSlot] = useState<number | null>(null);
  const onAvailable = useCallback((e: LayoutChangeEvent) => setAvailable(layoutWidth(e)), []);
  const onTemplate = useCallback((e: LayoutChangeEvent) => {
    const width = Math.ceil(layoutWidth(e));
    setMeasuredSlot((current) => Math.max(current ?? 0, width));
  }, []);

  // Like the built-in usage summary: nothing until there is something to show.
  if (!data) return null;
  const metrics = metricsOf(data, vis);
  // Every metric switched off: no line at all rather than an empty clickable row.
  if (metrics.length === 0) return null;
  const slotWidth = measuredSlot ?? ESTIMATED_SLOT_WIDTH;
  const layout = chooseLayout(available, metrics, slotWidth);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={describe(data, vis)}
      onPress={() => openPopover(HostPopover)}
      style={triggerStyle(theme)}
    >
      <View
        style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", overflow: "hidden" }}
        onLayout={onAvailable}
      >
        <MetricLine theme={theme} layout={layout} slotWidth={slotWidth} />
      </View>
      {/* Off-screen templates fix the slot width once, independent of live values. */}
      <View
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{ position: "absolute", top: 0, left: 0, width: 10_000, opacity: 0 }}
      >
        {SLOT_TEMPLATES.map((template) => (
          <Text
            key={template}
            onLayout={onTemplate}
            style={{ alignSelf: "flex-start", fontSize: FONT_SIZE, fontVariant: ["tabular-nums"] }}
          >
            {template}
          </Text>
        ))}
      </View>
    </Pressable>
  );
}

interface PreviewRowProps {
  theme: PluginTheme;
  icon: string;
  label: string;
  value: string;
  color: string;
  /** Null values draw as gaps, like the sparklines they feed. */
  values: readonly (number | null)[];
  /** A muted line under the label. */
  detail?: string;
}

function PreviewRow({ theme, icon, label, value, color, values, detail }: PreviewRowProps) {
  return (
    <View style={{ gap: 4 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: ICON_GAP }}>
        <Icon name={icon} size={ICON_SIZE} color={theme.colors.foregroundMuted} />
        <Text style={{ flex: 1, color: theme.colors.foregroundMuted, fontSize: FONT_SIZE }}>
          {label}
        </Text>
        <Text
          style={{ color: theme.colors.foreground, fontSize: FONT_SIZE, fontVariant: ["tabular-nums"] }}
        >
          {value}
        </Text>
      </View>
      {detail ? <Caption theme={theme} text={detail} /> : null}
      <Sparkline values={values} color={color} height={18} />
    </View>
  );
}

function Caption({ theme, text }: { theme: PluginTheme; text: string }) {
  return (
    <Text
      style={{ paddingLeft: ICON_SIZE + ICON_GAP, color: theme.colors.foregroundMuted, fontSize: FONT_SIZE - 1 }}
    >
      {text}
    </Text>
  );
}

/** macOS: what the RAM figure leaves out, and the pressure that colors it. */
function memoryDetail(memory: HostStats["memory"]): string | undefined {
  const parts: string[] = [];
  if (memory.cachedBytes !== null) parts.push(`Cached files ${formatBytes(memory.cachedBytes)}`);
  if (memory.pressure !== null) parts.push(`pressure ${memory.pressure}`);
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

function DiskSection({ theme, disks }: { theme: PluginTheme; disks: HostStats["disks"] }) {
  const total = sumDisks(disks);
  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: ICON_GAP }}>
        <Icon name="HardDrive" size={ICON_SIZE} color={theme.colors.foregroundMuted} />
        <Text style={{ flex: 1, color: theme.colors.foregroundMuted, fontSize: FONT_SIZE }}>
          Disk · {formatBytes(total.usedBytes)} / {formatBytes(total.totalBytes)}
        </Text>
        <Text
          style={{ color: theme.colors.foreground, fontSize: FONT_SIZE, fontVariant: ["tabular-nums"] }}
        >
          {formatPercent(total.percent)}
        </Text>
      </View>
      {/* statfs on an APFS volume counts every volume sharing its container, so say so: Finder and
          other tools often show the data volume alone. */}
      {disks.some((disk) => disk.fsType === "apfs") ? (
        <Caption theme={theme} text="APFS container: all volumes sharing it" />
      ) : null}
      {/* A single disk is the total itself: its meter, not a repeat of the same numbers. */}
      {disks.length === 1 ? <Meter theme={theme} percent={total.percent} height={METER_HEIGHT - 2} /> : null}
      {disks.length > 1 ? disks.map((disk) => {
        const percent = diskPercent(disk);
        return (
          <View key={disk.mount} style={{ gap: 3, paddingLeft: ICON_SIZE + ICON_GAP }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: ICON_GAP }}>
              <Text
                numberOfLines={1}
                ellipsizeMode="middle"
                style={{ flex: 1, color: theme.colors.foreground, fontSize: FONT_SIZE - 1 }}
              >
                {disk.mount}
              </Text>
              <Text
                style={{
                  color: theme.colors.foregroundMuted,
                  fontSize: FONT_SIZE - 1,
                  fontVariant: ["tabular-nums"],
                }}
              >
                {formatBytes(disk.usedBytes)} / {formatBytes(disk.totalBytes)} ·{" "}
                <Text style={{ color: percent >= 70 ? loadColor(theme, percent) : theme.colors.foreground }}>
                  {formatPercent(percent)}
                </Text>
              </Text>
            </View>
            <Meter theme={theme} percent={percent} height={METER_HEIGHT - 2} />
          </View>
        );
      }) : null}
    </View>
  );
}

/** The full readout: the popover and the screen show the same content. */
function HostDetails({ theme }: { theme: PluginTheme }) {
  const { data } = useHostStats();
  const vis = useDisplayOptions();
  if (!data) {
    return <Text style={{ color: theme.colors.foregroundMuted, fontSize: FONT_SIZE }}>Loading...</Text>;
  }

  const { current, history, memory, network, disks, gpus } = data;
  const gpu = gpuPercentOf(gpus);
  const vram = sumVram(gpus);

  return (
    <>
      <View style={{ gap: 2 }}>
        <Text style={{ color: theme.colors.foreground, fontSize: FONT_SIZE + 1 }}>{data.hostname}</Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: FONT_SIZE - 1 }}>
          up {formatUptime(data.uptimeSeconds)}
          {data.loadAverage ? ` · load ${data.loadAverage.map((n) => n.toFixed(2)).join(" ")}` : null}
        </Text>
      </View>
      {vis.cpu ? (
        <PreviewRow
          theme={theme}
          icon="Cpu"
          label={`CPU · ${data.cpuCount} cores`}
          value={formatPercent(current.cpuPercent)}
          color={loadColor(theme, current.cpuPercent)}
          values={history.map((s) => s.cpuPercent)}
        />
      ) : null}
      {gpu !== null && vis.gpu ? (
        <PreviewRow
          theme={theme}
          icon="Gauge"
          label={`GPU · ${gpus.map((entry) => entry.name).join(", ")}`}
          value={formatPercent(gpu)}
          color={loadColor(theme, gpu)}
          values={history.map((s) => s.gpuPercent)}
          detail={gpus.length > 1 ? `${gpus.length} GPUs: utilization averaged, VRAM summed` : undefined}
        />
      ) : null}
      {vis.memory ? (
        <PreviewRow
          theme={theme}
          icon="MemoryStick"
          label={`RAM · ${formatBytes(memory.usedBytes)} / ${formatBytes(memory.totalBytes)}`}
          value={formatPercent(memoryPercent(memory))}
          color={severityColor(theme, memorySeverity(memory))}
          values={history.map((s) => s.memoryPercent)}
          detail={memoryDetail(memory)}
        />
      ) : null}
      {gpu !== null && vis.vram ? (
        <PreviewRow
          theme={theme}
          icon="MemoryStick"
          label={`VRAM · ${formatBytes(vram.usedBytes)} / ${formatBytes(vram.totalBytes)}`}
          value={formatPercent(vram.percent)}
          color={loadColor(theme, vram.percent)}
          values={history.map((s) => s.vramPercent)}
        />
      ) : null}
      {network && vis.network ? (
        <>
          <PreviewRow
            theme={theme}
            icon="ArrowDown"
            label="Download · to this host"
            value={formatRate(current.rxBytesPerSec)}
            color={theme.colors.accent}
            values={scaleToPeak(history, (s) => s.rxBytesPerSec)}
          />
          <PreviewRow
            theme={theme}
            icon="ArrowUp"
            label="Upload · from this host"
            value={formatRate(current.txBytesPerSec)}
            color={theme.colors.accent}
            values={scaleToPeak(history, (s) => s.txBytesPerSec)}
          />
        </>
      ) : null}
      {disks.length > 0 && vis.disk ? <DiskSection theme={theme} disks={disks} /> : null}
    </>
  );
}

function HostPopover({ theme, layout, close, openScreen }: PluginPopoverProps) {
  const padding = layout.compact ? 16 : 12;
  return (
    // Since Paseo 0.20 a popover is a bounded canvas that cuts off what does not fit, so the readout
    // scrolls and the row below it stays in view.
    <View style={{ flex: 1, minHeight: 0, minWidth: 240, backgroundColor: theme.colors.surface1 }}>
      {/* No bounce: apps before 0.20 wrap this in their own scroll view, which should get the swipe. */}
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ gap: 10, paddingHorizontal: padding, paddingTop: padding, paddingBottom: 10 }}
        alwaysBounceVertical={false}
      >
        <HostDetails theme={theme} />
      </ScrollView>
      {/* The screen header has the host picker, and the footer line follows the host picked there. */}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Open the host monitor screen to pick another host"
        onPress={() => {
          close();
          openScreen({ screenId: HOST_SCREEN_ID });
        }}
        style={({ hovered }: PressableStateCallbackType & { hovered?: boolean }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: ICON_GAP,
          marginHorizontal: padding,
          marginBottom: padding,
          paddingVertical: 4,
          borderRadius: 6,
          backgroundColor: hovered ? theme.colors.surface2 : undefined,
        })}
      >
        <Icon name="Server" size={ICON_SIZE} color={theme.colors.foregroundMuted} />
        <Text style={{ flex: 1, color: theme.colors.foregroundMuted, fontSize: FONT_SIZE }}>
          Other hosts
        </Text>
        <Icon name="ChevronRight" size={ICON_SIZE} color={theme.colors.foregroundMuted} />
      </Pressable>
    </View>
  );
}

export const HOST_SCREEN_ID = "host";

export function HostScreen({ theme, layout }: PluginScreenProps) {
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{ gap: 12, padding: layout.compact ? 16 : 24, maxWidth: 560 }}
    >
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: FONT_SIZE }}>
        Pick a host in the header. The sidebar line follows the host picked here.
      </Text>
      <HostDetails theme={theme} />
    </ScrollView>
  );
}
