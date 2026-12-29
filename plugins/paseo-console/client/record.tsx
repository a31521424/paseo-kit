import { useRpc } from "@getpaseo/plugin/client";
import { Icon, Modal } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import {
  type Batch,
  type Board,
  type Criterion,
  EVENT_KIND_LABELS,
  type Milestone,
  MILESTONE_STATUS_LABELS,
  periodLabel,
  sortTasks,
  STATUS_LABELS,
  type TimelineEntry,
} from "../shared/model";
import { batchArchivedRpc } from "../shared/rpc";
import { Brief, Clamp, clock, dayLabel, elapsed, Row, SPACE, StatusIcon, type Theme, type, when } from "./ui-kit";

// ---- Goal ----

/** The batch goal and its acceptance criteria; evidence on tap. */
export function GoalView({ theme, board, batch }: { theme: Theme; board: Board; batch: Batch }) {
  const t = type(theme);
  const c = theme.colors;
  const stream = batch.mode === "stream";
  return (
    <View style={{ gap: SPACE.md }}>
      {stream ? (
        <Text style={[t.label, { color: board.mission ? c.foreground : c.statusWarning }]}>{board.mission ?? "控制台还没写这条流水的长期目标"}</Text>
      ) : (
        <Text style={[t.label, { color: batch.goal ? c.foreground : c.statusWarning }]}>{batch.goal ?? "控制台还没写本批目标"}</Text>
      )}
      {stream && batch.goal ? <Text style={[t.body, { color: c.foreground }]}>当前重点：{batch.goal}</Text> : null}
      {batch.criteria.length ? (
        <View style={{ gap: SPACE.xs }}>
          {batch.criteria.map((criterion) => (
            <CriterionRow key={criterion.id} theme={theme} criterion={criterion} />
          ))}
        </View>
      ) : null}
      <View style={{ gap: SPACE.xxs }}>
        {board.mission && !stream ? (
          <Clamp lines={2} style={[t.meta, { color: c.foregroundMuted }]}>
            长期目标：{board.mission}
          </Clamp>
        ) : null}
        <Clamp lines={2} style={[t.meta, { color: c.foregroundMuted }]}>
          范围：{batch.scope}
        </Clamp>
      </View>
    </View>
  );
}

function CriterionRow({ theme, criterion }: { theme: Theme; criterion: Criterion }) {
  const [open, setOpen] = useState(false);
  const t = type(theme);
  const c = theme.colors;
  return (
    <Row theme={theme} onPress={() => setOpen((v) => !v)}>
      <View style={{ flexDirection: "row", gap: SPACE.sm, alignItems: "flex-start" }}>
        <View style={{ paddingTop: 2 }}>
          <Icon name={criterion.met ? "CircleCheck" : "Circle"} size={14} color={criterion.met ? c.statusSuccess : c.foregroundMuted} />
        </View>
        <View style={{ flex: 1 }}>
          <Text numberOfLines={open ? undefined : 2} style={[t.body, { color: criterion.met ? c.foregroundMuted : c.foreground }]}>
            {criterion.text}
          </Text>
          {open && criterion.evidence ? <Text style={[t.meta, { color: c.foregroundMuted }]}>{criterion.evidence}</Text> : null}
        </View>
      </View>
    </Row>
  );
}

// ---- Milestones ----

function nextMilestone(milestones: Milestone[]) {
  return milestones.find((m) => m.status === "pending");
}

/** Compact strip for the header: connected dots and the next milestone's name. */
export function MilestoneStrip({ theme, milestones }: { theme: Theme; milestones: Milestone[] }) {
  if (!milestones.length) return null;
  const t = type(theme);
  const c = theme.colors;
  const next = nextMilestone(milestones);
  const reached = milestones.filter((m) => m.status === "reached").length;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
      <Icon name="Flag" size={13} color={c.foregroundMuted} />
      <View style={{ flexDirection: "row", alignItems: "center" }}>
        {milestones.map((m, index) => (
          <View key={m.id} style={{ flexDirection: "row", alignItems: "center" }}>
            {index ? <View style={{ width: 14, height: 2, backgroundColor: m.status === "reached" ? c.statusSuccess : c.surface2 }} /> : null}
            <View
              style={{
                width: 10,
                height: 10,
                borderRadius: 5,
                borderWidth: 2,
                borderColor: m.status === "reached" ? c.statusSuccess : m.status === "missed" ? c.statusDanger : m.id === next?.id ? c.accent : c.surface2,
                backgroundColor: m.status === "reached" ? c.statusSuccess : m.status === "missed" ? c.statusDanger : "transparent",
              }}
            />
          </View>
        ))}
      </View>
      <Text numberOfLines={1} style={[t.meta, { flex: 1, color: c.foregroundMuted }]}>
        {next ? `下一个：${next.title}` : `里程碑 ${reached}/${milestones.length} 达成`}
      </Text>
    </View>
  );
}

/** Vertical list for the wide layout and the goal tab. */
export function MilestoneList({ theme, board, milestones }: { theme: Theme; board: Board; milestones: Milestone[] }) {
  const t = type(theme);
  const c = theme.colors;
  const next = nextMilestone(milestones);
  return (
    <View>
      {milestones.map((m, index) => {
        const linked = board.tasks.filter((task) => m.taskIds.includes(task.id));
        const done = linked.filter((task) => task.status === "done").length;
        const last = index === milestones.length - 1;
        const isNext = m.id === next?.id;
        const color = m.status === "reached" ? c.statusSuccess : m.status === "missed" ? c.statusDanger : isNext ? c.accent : c.foregroundMuted;
        const right =
          m.status === "reached" && m.reachedAt
            ? when(m.reachedAt)
            : m.status === "pending"
              ? [m.target, linked.length ? `任务 ${done}/${linked.length}` : null].filter(Boolean).join(" · ")
              : MILESTONE_STATUS_LABELS[m.status];
        return (
          <View key={m.id} style={{ flexDirection: "row", gap: SPACE.md }}>
            <View style={{ alignItems: "center", width: 12 }}>
              <View
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: 5,
                  marginTop: 5,
                  borderWidth: 2,
                  borderColor: color,
                  backgroundColor: m.status === "reached" || m.status === "missed" ? color : "transparent",
                }}
              />
              {last ? null : <View style={{ flex: 1, width: 2, marginVertical: 2, backgroundColor: m.status === "reached" ? c.statusSuccess : c.surface2 }} />}
            </View>
            <View style={{ flex: 1, paddingBottom: last ? 0 : SPACE.md }}>
              <View style={{ flexDirection: "row", gap: SPACE.sm }}>
                <Text
                  numberOfLines={2}
                  style={[
                    t.body,
                    {
                      flex: 1,
                      color: m.status === "dropped" ? c.foregroundMuted : c.foreground,
                      fontWeight: isNext ? "600" : "400",
                      textDecorationLine: m.status === "dropped" ? "line-through" : "none",
                    },
                  ]}
                >
                  {m.title}
                </Text>
                <Text style={[t.meta, { color: c.foregroundMuted }]}>{right}</Text>
              </View>
              {m.note ? (
                <Text numberOfLines={2} style={[t.meta, { color: c.foregroundMuted }]}>
                  {m.note}
                </Text>
              ) : null}
            </View>
          </View>
        );
      })}
    </View>
  );
}

// ---- Activity ----

const KIND_ICONS: Record<TimelineEntry["kind"], string> = {
  batch: "Play",
  task: "Plus",
  status: "ArrowRight",
  stage: "ChevronsRight",
  priority: "ArrowUpDown",
  decision: "Scale",
  milestone: "Flag",
  criterion: "Target",
  input: "MessageCircle",
  artifact: "FileText",
  note: "StickyNote",
  risk: "TriangleAlert",
  incident: "Siren",
  release: "Rocket",
  report: "Bot",
};

function kindColor(theme: Theme, entry: TimelineEntry) {
  const c = theme.colors;
  if (entry.kind === "risk" || entry.kind === "incident") return c.statusDanger;
  if (entry.kind === "milestone" || entry.kind === "release") return c.statusSuccess;
  if (entry.by === "user") return c.accent;
  return c.foregroundMuted;
}

/** Day-grouped rows, newest first: time, kind icon, text (two lines). */
export function ActivityRows({ theme, entries }: { theme: Theme; entries: TimelineEntry[] }) {
  const t = type(theme);
  const c = theme.colors;
  let lastDay = "";
  return (
    <View style={{ gap: SPACE.sm }}>
      {entries.map((e, i) => {
        const day = dayLabel(e.at);
        const header = day !== lastDay;
        lastDay = day;
        return (
          <View key={`${e.at}-${i}`}>
            {header ? <Text style={[t.meta, { color: c.foregroundMuted, fontWeight: "600", marginTop: i ? SPACE.xs : 0, marginBottom: SPACE.xs }]}>{day}</Text> : null}
            <View style={{ flexDirection: "row", gap: SPACE.md, alignItems: "flex-start" }}>
              <Text style={[t.meta, { color: c.foregroundMuted, width: 38, paddingTop: 1 }]}>{clock(e.at)}</Text>
              <View style={{ paddingTop: 2 }} accessibilityLabel={EVENT_KIND_LABELS[e.kind]}>
                <Icon name={KIND_ICONS[e.kind]} size={13} color={kindColor(theme, e)} />
              </View>
              <View style={{ flex: 1 }}>
                <Brief theme={theme} text={e.text} titleStyle={t.body} color={e.important ? c.foreground : c.foregroundMuted} />
              </View>
            </View>
          </View>
        );
      })}
    </View>
  );
}

/** Key events with a "show all" toggle. */
export function Activity({ theme, timeline, initial }: { theme: Theme; timeline: TimelineEntry[]; initial: number }) {
  const [all, setAll] = useState(false);
  const [limit, setLimit] = useState(initial);
  const t = type(theme);
  const c = theme.colors;
  if (!timeline.length) return <Text style={[t.body, { color: c.foregroundMuted }]}>还没有事件。</Text>;
  const pool = (all ? timeline : timeline.filter((e) => e.important)).slice().reverse();
  const shown = pool.slice(0, limit);
  return (
    <View style={{ gap: SPACE.md }}>
      <ActivityRows theme={theme} entries={shown} />
      <View style={{ flexDirection: "row", gap: SPACE.lg }}>
        {pool.length > shown.length ? (
          <Text accessibilityRole="button" onPress={() => setLimit((n) => n + 20)} style={[t.meta, { color: c.accent }]}>
            更早的 {pool.length - shown.length} 条
          </Text>
        ) : null}
        <Text accessibilityRole="button" onPress={() => setAll((v) => !v)} style={[t.meta, { color: c.foregroundMuted }]}>
          {all ? "只看关键事件" : `含例行变更（共 ${timeline.length} 条）`}
        </Text>
      </View>
    </View>
  );
}

// ---- Past batches ----

export function PastBatchList({ theme, board }: { theme: Theme; board: Board }) {
  const [selected, setSelected] = useState<string | null>(null);
  const t = type(theme);
  const c = theme.colors;
  if (!board.pastBatches.length) return <Text style={[t.body, { color: c.foregroundMuted }]}>这是第一批。</Text>;
  const current = board.pastBatches.find((b) => b.id === selected);
  return (
    <View style={{ gap: SPACE.xs }}>
      {[...board.pastBatches].reverse().map((b) => (
        <Row key={b.id} theme={theme} onPress={() => setSelected(b.id)} style={{ paddingVertical: SPACE.sm }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
            <Icon name="Archive" size={14} color={c.foregroundMuted} />
            <View style={{ flex: 1 }}>
              <Text numberOfLines={1} style={[t.body, { color: c.foreground, fontWeight: "500" }]}>
                {b.mode === "stream" ? `${b.id} · ${periodLabel(b)}` : `${b.id} ${b.title}`}
              </Text>
              <Text numberOfLines={1} style={[t.meta, { color: c.foregroundMuted }]}>
                {b.mode === "stream"
                  ? b.outcome
                  : `完成 ${b.done}/${b.total} · ${when(b.startedAt)} · 历时 ${elapsed(b.startedAt, b.finishedAt)}`}
              </Text>
            </View>
            <Icon name="ChevronRight" size={14} color={c.foregroundMuted} />
          </View>
        </Row>
      ))}
      {current ? (
        <Modal title={current.mode === "stream" ? `${current.id} · ${current.title} · ${periodLabel(current)}` : `${current.id} ${current.title}`} open onOpenChange={(open) => (open ? null : setSelected(null))}>
          <Modal.Content>
            <ArchivedBatchView theme={theme} consoleId={board.consoleId} batchId={current.id} outcome={current.outcome} />
          </Modal.Content>
        </Modal>
      ) : null}
    </View>
  );
}

function ArchivedBatchView({ theme, consoleId, batchId, outcome }: { theme: Theme; consoleId: string; batchId: string; outcome?: string }) {
  const read = useRpc(batchArchivedRpc);
  const query = useQuery({ queryKey: ["paseo-console", "archived", consoleId, batchId], queryFn: () => read({ consoleId, batchId }) });
  const t = type(theme);
  const c = theme.colors;
  if (query.isLoading) return <Text style={[t.body, { color: c.foregroundMuted }]}>读取中…</Text>;
  const archive = query.data?.archive;
  if (!archive) return <Text style={[t.body, { color: c.foregroundMuted }]}>这一批在归档功能上线前结束，只有摘要：{outcome}</Text>;
  const fakeBoard = { tasks: archive.tasks } as Board;
  return (
    <View style={{ gap: SPACE.xl }}>
      {outcome ? <Text style={[t.body, { color: c.foreground }]}>{outcome}</Text> : null}
      {archive.batch.mode !== "stream" || archive.batch.goal || archive.batch.criteria.length ? (
        <View style={{ gap: SPACE.md }}>
          <Text style={[t.label, { color: c.foreground, fontWeight: "600" }]}>目标与验收</Text>
          <Text style={[t.body, { color: c.foreground }]}>{archive.batch.goal ?? "（未写目标）"}</Text>
          {archive.batch.criteria.map((criterion) => (
            <CriterionRow key={criterion.id} theme={theme} criterion={criterion} />
          ))}
        </View>
      ) : null}
      {archive.batch.milestones.length ? (
        <View style={{ gap: SPACE.md }}>
          <Text style={[t.label, { color: c.foreground, fontWeight: "600" }]}>里程碑</Text>
          <MilestoneList theme={theme} board={fakeBoard} milestones={archive.batch.milestones} />
        </View>
      ) : null}
      <View style={{ gap: SPACE.sm }}>
        <Text style={[t.label, { color: c.foreground, fontWeight: "600" }]}>任务</Text>
        {sortTasks(archive.tasks).map((task) => (
          <View key={task.id} style={{ flexDirection: "row", gap: SPACE.sm, alignItems: "center" }}>
            <StatusIcon theme={theme} status={task.status} size={14} />
            <Text numberOfLines={1} style={[t.body, { flex: 1, color: c.foreground }]}>
              {task.title}
            </Text>
            <Text style={[t.meta, { color: c.foregroundMuted }]}>{STATUS_LABELS[task.status]}</Text>
          </View>
        ))}
      </View>
      {archive.timeline.length ? (
        <View style={{ gap: SPACE.md }}>
          <Text style={[t.label, { color: c.foreground, fontWeight: "600" }]}>关键事件</Text>
          <ActivityRows theme={theme} entries={archive.timeline.filter((e) => e.important).reverse()} />
        </View>
      ) : null}
    </View>
  );
}
