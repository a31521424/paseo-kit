import type { PluginHostProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { type ReactNode, useState } from "react";
import { Pressable, Text, type TextStyle, View, type ViewStyle } from "react-native";
import { type Stage, STAGE_LABELS, STAGES, type TaskStatus } from "../shared/model";

export type Theme = PluginHostProps["theme"];
type Colors = Theme["colors"];

// ---- Tokens ----

export const SPACE = { xxs: 2, xs: 4, sm: 6, md: 8, lg: 12, xl: 16, xxl: 24 } as const;
export const RADIUS = { sm: 6, md: 8, lg: 12 } as const;

export const fs = (theme: Theme) => ({
  sm: theme.fontSize?.sm ?? 12,
  base: theme.fontSize?.base ?? 14,
  lg: theme.fontSize?.lg ?? 16,
  xl: theme.fontSize?.xl ?? 18,
  xxl: theme.fontSize?.["2xl"] ?? 22,
});

/** Four steps only: title, label (row titles), body (secondary lines), meta (tertiary). */
export function type(theme: Theme) {
  const f = fs(theme);
  const step = (size: number, ratio: number, weight: TextStyle["fontWeight"] = "400"): TextStyle => ({
    fontSize: size,
    lineHeight: Math.round(size * ratio),
    fontWeight: weight,
  });
  return {
    title: step(f.lg, 1.35, "600"),
    label: step(f.base, 1.45, "500"),
    body: step(f.base - 1, 1.5),
    meta: step(f.sm, 1.45),
  };
}

function channels(color: string): number[] | null {
  const hex = color.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    const digits = hex[1].length === 3 ? [...hex[1]].map((d) => d + d) : hex[1].match(/../g)!;
    return digits.map((d) => parseInt(d, 16));
  }
  const fn = color.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i);
  return fn ? fn.slice(1, 4).map(Number) : null;
}

export function isLight(colors: Colors): boolean | null {
  const rgb = channels(colors.surface0);
  if (!rgb) return null;
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.4;
}

export function withAlpha(color: string, alpha: number): string | null {
  const rgb = channels(color);
  return rgb ? `rgba(${rgb.join(", ")}, ${alpha})` : null;
}

/** A same-hue wash for status backgrounds. */
export function tint(color: string, colors: Colors, strength = 1): string {
  return withAlpha(color, (isLight(colors) ? 0.1 : 0.14) * strength) ?? colors.surface2;
}

/** Depth without borders: a faint ring plus lift in light themes, one white ring in dark ones. */
export function raised(colors: Colors): ViewStyle {
  const light = isLight(colors);
  if (light === null) return { borderWidth: 1, borderColor: colors.border };
  return {
    boxShadow: light
      ? "0px 0px 0px 1px rgba(0, 0, 0, 0.06), 0px 1px 2px -1px rgba(0, 0, 0, 0.06), 0px 2px 4px 0px rgba(0, 0, 0, 0.04)"
      : "0px 0px 0px 1px rgba(255, 255, 255, 0.08)",
  };
}

// ---- Status ----

export function statusColor(theme: Theme, status: TaskStatus): string {
  const c = theme.colors;
  switch (status) {
    case "done":
      return c.statusSuccess;
    case "working":
      return c.accent;
    case "waiting_user":
    case "waiting_external":
      return c.statusWarning;
    case "blocked":
      return c.statusDanger;
    default:
      return c.foregroundMuted;
  }
}

export const STATUS_ICONS: Record<TaskStatus, string> = {
  queued: "Circle",
  working: "CircleDot",
  waiting_user: "CircleHelp",
  waiting_external: "Hourglass",
  blocked: "Ban",
  done: "CircleCheck",
  moved_out: "CornerUpRight",
  dropped: "CircleSlash",
};

export function StatusIcon({ theme, status, size = 16 }: { theme: Theme; status: TaskStatus; size?: number }) {
  return <Icon name={STATUS_ICONS[status]} size={size} color={statusColor(theme, status)} />;
}

// ---- Primitives ----

export function Card({ theme, children, tone, style }: { theme: Theme; children: ReactNode; tone?: string; style?: ViewStyle }) {
  return (
    <View
      style={[
        {
          backgroundColor: tone ? tint(tone, theme.colors, 0.8) : theme.colors.surface1,
          borderRadius: RADIUS.lg,
          padding: SPACE.lg,
          marginBottom: SPACE.md,
        },
        tone ? { borderWidth: 1, borderColor: withAlpha(tone, 0.35) ?? theme.colors.border } : raised(theme.colors),
        style ?? {},
      ]}
    >
      {children}
    </View>
  );
}

/** A section heading: 14px icon, label-size semibold title, optional count and trailing action. */
export function SectionTitle({
  theme,
  icon,
  title,
  count,
  color,
  trailing,
  onTrailing,
}: {
  theme: Theme;
  icon: string;
  title: string;
  count?: string | number;
  color?: string;
  trailing?: string;
  onTrailing?: () => void;
}) {
  const t = type(theme);
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm, marginBottom: SPACE.md }}>
      <Icon name={icon} size={14} color={color ?? theme.colors.foregroundMuted} />
      <Text accessibilityRole="header" style={[t.label, { fontWeight: "600", color: color ?? theme.colors.foreground }]}>
        {title}
      </Text>
      {count !== undefined ? <Text style={[t.meta, { color: theme.colors.foregroundMuted }]}>{count}</Text> : null}
      <View style={{ flex: 1 }} />
      {trailing ? (
        <Pressable accessibilityRole="button" disabled={!onTrailing} onPress={onTrailing}>
          <Text style={[t.meta, { color: onTrailing ? theme.colors.accent : theme.colors.foregroundMuted }]}>{trailing}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export function Button({
  theme,
  label,
  onPress,
  primary,
  disabled,
  icon,
  tone,
}: {
  theme: Theme;
  label: string;
  onPress: () => void;
  primary?: boolean;
  disabled?: boolean;
  icon?: string;
  /** Colors the icon of a secondary button, e.g. a green check. */
  tone?: string;
}) {
  const color = primary ? theme.colors.accentForeground : theme.colors.foreground;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: SPACE.xs,
        height: 32,
        paddingHorizontal: SPACE.md + 2,
        borderRadius: RADIUS.sm,
        backgroundColor: primary ? theme.colors.accent : theme.colors.surface2,
        opacity: disabled ? 0.5 : pressed ? 0.8 : 1,
      })}
    >
      {icon ? <Icon name={icon} size={14} color={tone ?? color} /> : null}
      <Text style={[type(theme).meta, { color, fontWeight: "500" }]}>{label}</Text>
    </Pressable>
  );
}

/** A full-width row that tints on press; for list rows and disclosure rows. */
export function Row({ theme, onPress, children, style }: { theme: Theme; onPress?: () => void; children: ReactNode; style?: ViewStyle }) {
  return (
    <Pressable
      accessibilityRole={onPress ? "button" : undefined}
      disabled={!onPress}
      onPress={onPress}
      style={({ pressed }) => [{ borderRadius: RADIUS.sm, backgroundColor: pressed ? theme.colors.surface2 : "transparent" }, style ?? {}]}
    >
      {children}
    </Pressable>
  );
}

/** "✓ 4 项已完成 ›" style disclosure: says what is inside. */
export function Disclosure({ theme, icon, text, open, onPress, color }: { theme: Theme; icon: string; text: string; open: boolean; onPress: () => void; color?: string }) {
  const t = type(theme);
  return (
    <Row theme={theme} onPress={onPress} style={{ paddingVertical: SPACE.sm, paddingHorizontal: SPACE.xs }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
        <Icon name={icon} size={14} color={color ?? theme.colors.foregroundMuted} />
        <Text style={[t.body, { flex: 1, color: color ?? theme.colors.foregroundMuted }]}>{text}</Text>
        <Icon name={open ? "ChevronDown" : "ChevronRight"} size={14} color={theme.colors.foregroundMuted} />
      </View>
    </Row>
  );
}

export function Tabs<K extends string>({ theme, tabs, value, onChange }: { theme: Theme; tabs: { key: K; label: string; count?: string }[]; value: K; onChange: (key: K) => void }) {
  const t = type(theme);
  return (
    <View style={{ flexDirection: "row", gap: SPACE.lg, borderBottomWidth: 1, borderBottomColor: theme.colors.border, marginBottom: SPACE.md }}>
      {tabs.map((tab) => {
        const active = tab.key === value;
        return (
          <Pressable
            key={tab.key}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            onPress={() => onChange(tab.key)}
            style={{ paddingBottom: SPACE.sm, borderBottomWidth: 2, borderBottomColor: active ? theme.colors.accent : "transparent", marginBottom: -1 }}
          >
            <Text style={[t.body, { color: active ? theme.colors.foreground : theme.colors.foregroundMuted, fontWeight: active ? "600" : "400" }]}>
              {tab.label}
              {tab.count ? <Text style={{ color: theme.colors.foregroundMuted, fontWeight: "400" }}> {tab.count}</Text> : null}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function Chip({ theme, label, color, onPress, filled }: { theme: Theme; label: string; color?: string; onPress?: () => void; filled?: boolean }) {
  const tone = color ?? theme.colors.foregroundMuted;
  const body = (
    <View style={{ borderRadius: RADIUS.sm, paddingHorizontal: SPACE.sm, paddingVertical: 1, backgroundColor: filled ? tone : tint(tone, theme.colors, 1.2) }}>
      <Text style={[type(theme).meta, { color: filled ? theme.colors.accentForeground : tone, fontWeight: "500" }]}>{label}</Text>
    </View>
  );
  if (!onPress) return body;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress}>
      {body}
    </Pressable>
  );
}

/** Thin progress: one segment per task, done solid, working a wash, others track. */
export function TaskProgressBar({ theme, statuses, height = 6 }: { theme: Theme; statuses: TaskStatus[]; height?: number }) {
  return (
    <View style={{ flexDirection: "row", height, gap: 2 }}>
      {statuses.length === 0 ? <View style={{ flex: 1, borderRadius: height, backgroundColor: theme.colors.surface2 }} /> : null}
      {statuses.map((status, index) => (
        <View
          key={index}
          style={{
            flex: 1,
            borderRadius: height,
            backgroundColor:
              status === "done"
                ? theme.colors.statusSuccess
                : status === "queued"
                  ? theme.colors.surface2
                  : status === "working"
                    ? (withAlpha(theme.colors.accent, 0.45) ?? theme.colors.accent)
                    : (withAlpha(statusColor(theme, status), 0.7) ?? statusColor(theme, status)),
          }}
        />
      ))}
    </View>
  );
}

/** Full stage strip, for task details. */
export function StageBar({ theme, stage, done }: { theme: Theme; stage?: Stage; done: boolean }) {
  const current = stage ? STAGES.indexOf(stage) : -1;
  const t = type(theme);
  return (
    <View style={{ flexDirection: "row", gap: 3 }}>
      {STAGES.map((step, index) => {
        const passed = done || index < current;
        const active = !done && index === current;
        return (
          <View key={step} style={{ flex: 1 }}>
            <View
              style={{
                height: 4,
                borderRadius: 2,
                backgroundColor: passed ? theme.colors.statusSuccess : active ? theme.colors.accent : theme.colors.surface2,
              }}
            />
            <Text
              numberOfLines={1}
              style={[t.meta, { marginTop: 3, color: active ? theme.colors.foreground : theme.colors.foregroundMuted, fontWeight: active ? "600" : "400" }]}
            >
              {STAGE_LABELS[step]}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

/** The stage as a small chip: six short ticks and the current step's name. Secondary to the task's own progress. */
export function StageChip({ theme, stage, done }: { theme: Theme; stage?: Stage; done: boolean }) {
  const current = stage ? STAGES.indexOf(stage) : -1;
  const t = type(theme);
  if (current < 0 && !done) return null;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.xs }}>
      <View style={{ flexDirection: "row", gap: 2 }}>
        {STAGES.map((step, index) => (
          <View
            key={step}
            style={{
              width: 8,
              height: 3,
              borderRadius: 1.5,
              backgroundColor:
                done || index < current ? theme.colors.statusSuccess : index === current ? theme.colors.accent : theme.colors.surface2,
            }}
          />
        ))}
      </View>
      <Text style={[t.meta, { color: theme.colors.foregroundMuted }]}>{done ? "已完成" : `${STAGE_LABELS[stage!]}阶段`}</Text>
    </View>
  );
}

/** Text clamped to `lines`; tap toggles the full text. */
export function Clamp({ lines, style, children }: { lines: number; style: TextStyle | TextStyle[]; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Pressable accessibilityRole="button" onPress={() => setOpen((v) => !v)}>
      <Text numberOfLines={open ? undefined : lines} style={style}>
        {children}
      </Text>
    </Pressable>
  );
}

// ---- Title + description ----

const HARD_BREAKS = new Set(["：", "。", "；", ";", "\n"]);
const SOFT_BREAKS = new Set(["，", ","]);
const OPEN_BRACKETS = new Set(["「", "『", "（", "(", "“", "《"]);
const CLOSE_BRACKETS = new Set(["」", "』", "）", ")", "”", "》"]);

/**
 * Splits free text written by agents into a one-line title and a description. The title is the
 * part before the first "：" / "。" / "；" (or an early "，"); short text is title only.
 */
export function splitSummary(raw: string, max = 32): { title: string; detail?: string; long?: boolean } {
  const text = raw.trim();
  if (text.length <= max && !text.includes("\n")) return { title: text.replace(/[。.]$/, "") };
  let cut = -1;
  let depth = 0;
  for (let i = 0; i < Math.min(text.length, 40); i += 1) {
    const ch = text[i];
    if (OPEN_BRACKETS.has(ch)) depth += 1;
    else if (CLOSE_BRACKETS.has(ch)) depth = Math.max(0, depth - 1);
    // Never cut inside 「…」 or （…）: "T02「A：B」完成" keeps its quoted title whole.
    if (i < 4 || depth > 0) continue;
    if (HARD_BREAKS.has(ch) || (ch === ":" && text[i + 1] !== "/")) {
      cut = i;
      break;
    }
  }
  if (cut < 0) {
    let soft = 0;
    for (let i = 0; i < Math.min(text.length, max); i += 1) {
      if (OPEN_BRACKETS.has(text[i])) soft += 1;
      else if (CLOSE_BRACKETS.has(text[i])) soft = Math.max(0, soft - 1);
      if (i >= 6 && soft === 0 && SOFT_BREAKS.has(text[i])) {
        cut = i;
        break;
      }
    }
  }
  if (cut < 0) return { title: text, long: true };
  const title = text.slice(0, cut).trim();
  const detail = text.slice(cut + 1).trim();
  return detail ? { title, detail } : { title };
}

/** Title on one line; tap to show the full title and the description. */
export function Brief(props: {
  theme: Theme;
  text: string;
  prefix?: string;
  titleStyle: TextStyle | TextStyle[];
  color?: string;
}) {
  const { theme, text, prefix, titleStyle, color } = props;
  const [open, setOpen] = useState(false);
  const t = type(theme);
  const c = theme.colors;
  const { title, detail, long } = splitSummary(text);
  const expandable = Boolean(detail || long);
  const head = (
    <Text numberOfLines={open ? undefined : 1} style={[titleStyle, { flex: 1, color: color ?? c.foreground }]}>
      {prefix ? <Text style={{ color: c.foregroundMuted }}>{prefix} </Text> : null}
      {title}
    </Text>
  );
  if (!expandable) return <View style={{ flexDirection: "row" }}>{head}</View>;
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen((v) => !v)}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: SPACE.xs }}>
        {head}
        <View style={{ paddingTop: 3 }}>
          <Icon name={open ? "ChevronUp" : "ChevronDown"} size={12} color={c.foregroundMuted} />
        </View>
      </View>
      {open && detail ? <Text style={[t.body, { color: c.foregroundMuted, marginTop: SPACE.xxs }]}>{detail}</Text> : null}
    </Pressable>
  );
}

// ---- Time ----

const two = (n: number) => String(n).padStart(2, "0");
/** Local time: "HH:MM" today, "MM-DD HH:MM" this year, otherwise the date. */
export function when(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const hm = `${two(d.getHours())}:${two(d.getMinutes())}`;
  if (d.toDateString() === now.toDateString()) return hm;
  if (d.getFullYear() === now.getFullYear()) return `${two(d.getMonth() + 1)}-${two(d.getDate())} ${hm}`;
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}
export const clock = (iso: string) => {
  const d = new Date(iso);
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
};
/** "刚刚 / 5 分钟前 / 3 小时前 / 2 天前". */
export function ago(iso: string): string {
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} 小时前`;
  return `${Math.round(hours / 24)} 天前`;
}
export function dayLabel(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date(today.getTime() - 86_400_000);
  if (d.toDateString() === today.toDateString()) return "今天";
  if (d.toDateString() === yesterday.toDateString()) return "昨天";
  return `${two(d.getMonth() + 1)}-${two(d.getDate())} 周${"日一二三四五六"[d.getDay()]}`;
}
export function elapsed(fromIso: string, toIso?: string): string {
  const minutes = Math.max(0, Math.round(((toIso ? Date.parse(toIso) : Date.now()) - Date.parse(fromIso)) / 60_000));
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} 小时${minutes % 60 ? ` ${minutes % 60} 分` : ""}`;
  return `${Math.floor(hours / 24)} 天 ${hours % 24} 小时`;
}
