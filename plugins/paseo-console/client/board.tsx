import {
  type PluginAgentPanelProps,
  useAgent,
  useRpc,
  useSubscription,
  useWorkspaceLayout,
} from "@getpaseo/plugin/client";
import {
  Icon,
  Markdown,
  ScrollView,
  TextInput,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, type ScrollView as RNScrollView, Text, View } from "react-native";
import { type Attention, deriveAttention } from "../shared/attention";
import { computeDrift, type Drift, driftSeverity } from "../shared/drift";
import {
  type Board,
  type ChildFact,
  type Decision,
  INPUT_KIND_LABELS,
  type Milestone,
  activityOf,
  KIND_LABELS,
  periodLabel,
  PRIORITIES,
  readMarker,
  sortTasks,
  STAGE_LABELS,
  STATUS_LABELS,
  type Task,
  type UserInput,
} from "../shared/model";
import {
  artifactReadRpc,
  boardGetRpc,
  boardWatch,
  inputDiscardRpc,
  inputDraftRpc,
  inputSendRpc,
  reviewConfirmRpc,
  taskPriorityRpc,
} from "../shared/rpc";
import {
  Activity,
  GoalView,
  MilestoneList,
  MilestoneStrip,
  PastBatchList,
} from "./record";
import {
  ago,
  Brief,
  clock,
  Button,
  Card,
  Chip,
  Clamp,
  Disclosure,
  elapsed,
  RADIUS,
  raised,
  Row,
  SectionTitle,
  SPACE,
  splitSummary,
  StageBar,
  StageChip,
  StatusIcon,
  statusColor,
  Tabs,
  type Theme,
  tint,
  type,
  when,
  withAlpha,
} from "./ui-kit";

const LIVE = new Set(["running", "initializing"]);
// Below this width (a board beside the chat) everything stays in one column; two columns only when maximized.
const WIDE = 1200;

export function BoardPanel({
  params,
  theme,
  layout,
  tab,
  workspaceId,
}: PluginAgentPanelProps) {
  const consoleId = params.agentId;
  const { setTitle } = tab;
  const marker = useAgent(consoleId, (agent) => readMarker(agent.metadata));
  const cwd = useAgent(consoleId, (agent) => agent.cwd);
  const workspace = useWorkspaceLayout(workspaceId);
  // Paseo's file panel only reads inside the workspace; anything else is previewed on the board.
  const openFile = useCallback(
    (path: string) => {
      if (!cwd || !path.startsWith(`${cwd.replace(/\/$/, "")}/`)) return false;
      try {
        const state = workspace.get();
        const boardTab = state.tabs.find((t) => t.panelId.endsWith("/board") && t.params.agentId === consoleId);
        workspace.open(
          { panelId: "paseo/file", params: { path } },
          boardTab?.paneId ? { placement: { type: "split", paneId: boardTab.paneId, side: "right" } } : undefined,
        );
        return true;
      } catch {
        return false;
      }
    },
    [cwd, workspace, consoleId],
  );
  const [board, setBoard] = useState<Board | null | undefined>(undefined);
  const [width, setWidth] = useState(0);
  useSubscription(boardWatch, { consoleId }, (event) => setBoard(event.board));
  const getBoard = useRpc(boardGetRpc);
  const children = useQuery({
    queryKey: ["paseo-console", "children", consoleId, board?.revision],
    queryFn: async () => (await getBoard({ consoleId })).children,
    refetchInterval: 8000,
  });
  const facts: ChildFact[] = children.data ?? [];

  useEffect(() => {
    setTitle(board?.batch ? `看板 · ${board.batch.title}` : null);
  }, [board?.batch?.title, setTitle]);

  const pad = layout.compact ? SPACE.lg : SPACE.xl;
  const t = type(theme);
  let body: ReactNode;
  if (board === undefined)
    body = (
      <Text
        style={[t.body, { padding: pad, color: theme.colors.foregroundMuted }]}
      >
        正在读取看板…
      </Text>
    );
  else if (!board || !board.batch) {
    body = (
      <View style={{ padding: pad, gap: SPACE.md, maxWidth: 560 }}>
        <Text style={[t.title, { color: theme.colors.foreground }]}>
          控制台看板
        </Text>
        {board?.mission ? (
          <Text style={[t.body, { color: theme.colors.foregroundMuted }]}>
            长期目标：{board.mission}
          </Text>
        ) : null}
        <Text style={[t.body, { color: theme.colors.foregroundMuted }]}>
          {marker?.role === "console"
            ? "控制台已启用，还没有开始。一批要一起交付的事，它会先写下目标和验收标准；持续接需求时，它会开一条流水，随来随做。"
            : "这个会话还不是控制台。在它的输入框里输入 /console <本批范围> 启用。"}
        </Text>
        {board?.pastBatches.length ? (
          <PastBatchList theme={theme} board={board} />
        ) : null}
      </View>
    );
  } else
    body = (
      <BoardBody
        theme={theme}
        board={board}
        facts={facts}
        openFile={openFile}
        pad={pad}
        wide={!layout.compact && width >= WIDE}
      />
    );

  return (
    <View
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
    >
      {body}
    </View>
  );
}

function BoardBody({
  theme,
  board,
  facts,
  openFile,
  pad,
  wide,
}: {
  theme: Theme;
  board: Board;
  facts: ChildFact[];
  openFile: (path: string) => boolean;
  pad: number;
  wide: boolean;
}) {
  const tasks = useMemo(() => sortTasks(board.tasks), [board.tasks]);
  const drift = useMemo(
    () => computeDrift(board, facts, { grace: true }),
    [board, facts],
  );
  const att = useMemo(() => deriveAttention(board), [board]);
  const [openTask, setOpenTask] = useState<string | null>(null);
  const [showContext, setShowContext] = useState(false);
  const scroll = useRef<RNScrollView | null>(null);
  const selected = tasks.find((task) => task.id === openTask);
  const stream = board.batch!.mode === "stream";
  // Focus: while a question waits for the user, it owns the board; everything else steps back.
  const focus = att.asks.length > 0;
  const activeTasks = tasks.filter(
    (task) => !["done", "moved_out", "dropped"].includes(task.status),
  ).length;

  const header = (
    <Header
      theme={theme}
      board={board}
      tasks={tasks}
      facts={facts}
      att={att}
      drift={drift}
      focus={focus}
      wide={wide}
    />
  );
  const action = <ActionCenter theme={theme} board={board} att={att} />;
  const taskCard = (
    <TaskCard
      theme={theme}
      tasks={tasks}
      facts={facts}
      onOpen={(id) => {
        setOpenTask((current) => (current === id ? null : id));
        if (!wide) scroll.current?.scrollTo({ y: 0, animated: false });
      }}
      stream={stream}
      selectedId={openTask}
    />
  );
  const detail = selected ? (
    <TaskPanel
      theme={theme}
      board={board}
      task={selected}
      facts={facts.filter((c) => c.taskId === selected.id)}
      onClose={() => setOpenTask(null)}
      openFile={openFile}
      // Wide: the task's card beside it already shows the summary.
      skipSummary={
        wide &&
        !focus &&
        ACTIVE_ORDER.includes(selected.status) &&
        !followerMap(tasks.filter((x) => !TERMINAL.has(x.status))).has(selected.id)
      }
    />
  ) : null;
  const info = <InfoTabs theme={theme} board={board} initial={wide ? 12 : 4} />;

  let content: ReactNode;
  if (detail && !wide) {
    // Narrow: the task takes the whole board until "返回".
    content = <View style={{ width: "100%", maxWidth: 920, alignSelf: "center" }}>{detail}</View>;
  } else if (focus) {
    content = (
      <View style={{ width: "100%", maxWidth: 760, alignSelf: "center" }}>
        {header}
        {action}
        <Disclosure
          theme={theme}
          icon="Layers"
          text={`参考：${activeTasks} 项任务在推进 · 目标 · 动态`}
          open={showContext}
          onPress={() => setShowContext((v) => !v)}
        />
        {showContext ? (
          <View style={{ marginTop: SPACE.sm }}>
            {detail ?? (
              <>
                {taskCard}
                {info}
              </>
            )}
          </View>
        ) : null}
      </View>
    );
  } else if (wide) {
    content = (
      <View style={{ width: "100%", maxWidth: 1280, alignSelf: "center" }}>
        {header}
        <View
          style={{
            flexDirection: "row",
            gap: SPACE.xl,
            alignItems: "flex-start",
          }}
        >
          <View style={{ flex: 3, minWidth: 0 }}>
            {action}
            {taskCard}
          </View>
          <View style={{ flex: 2, minWidth: 0 }}>{detail ?? info}</View>
        </View>
      </View>
    );
  } else {
    content = (
      <View style={{ width: "100%", maxWidth: 920, alignSelf: "center" }}>
        {header}
        {action}
        {taskCard}
        {info}
      </View>
    );
  }

  return (
    <View style={{ flex: 1 }}>
      <ScrollView
        ref={scroll}
        style={{ flex: 1 }}
        contentContainerStyle={{ padding: pad, paddingBottom: SPACE.xxl }}
      >
        {content}
      </ScrollView>
      {att.drafts.length ? (
        <DraftTray theme={theme} board={board} drafts={att.drafts} pad={pad} />
      ) : null}

    </View>
  );
}

const criteriaCount = (board: Board) => {
  const criteria = board.batch!.criteria;
  return criteria.length
    ? `验收 ${criteria.filter((c) => c.met).length}/${criteria.length}`
    : undefined;
};

// ---- Header: one glance answers "how is it going" ----

function health(
  theme: Theme,
  board: Board,
  tasks: Task[],
  att: Attention,
  drift: Drift[],
) {
  const c = theme.colors;
  const batch = board.batch!;
  if (batch.status === "finished")
    return {
      label: batch.mode === "stream" ? "已结束" : "已收口",
      color: c.statusSuccess,
    };
  if (
    att.asks.some((d) => d.blocking) ||
    tasks.some((t) => t.status === "blocked")
  )
    return { label: "受阻", color: c.statusDanger };
  if (att.asks.length) return { label: "等你决定", color: c.statusWarning };
  if (att.chat) return { label: "等你回复", color: c.statusWarning };
  if (batch.status === "planning")
    return { label: "开局对齐", color: c.statusWarning };
  if (drift.some((d) => driftSeverity(d.kind) === "warn"))
    return { label: "需核对", color: c.statusWarning };
  return {
    label: batch.mode === "stream" ? "推进中" : "顺利",
    color: c.statusSuccess,
  };
}

function Header(props: {
  theme: Theme;
  board: Board;
  tasks: Task[];
  facts: ChildFact[];
  att: Attention;
  drift: Drift[];
  focus: boolean;
  wide: boolean;
}) {
  const { theme, board, tasks, facts, att, drift, focus, wide } = props;
  const batch = board.batch!;
  const t = type(theme);
  const c = theme.colors;
  const stream = batch.mode === "stream";
  const counted = tasks.filter(
    (task) => task.status !== "moved_out" && task.status !== "dropped",
  );
  const done = counted.filter((task) => task.status === "done").length;
  const open = counted.filter((task) => task.status !== "done");
  const carried = open.filter((task) => task.carriedFrom).length;
  const waiting = counted.filter(
    (task) => task.status === "waiting_external" || task.status === "blocked",
  ).length;
  const moving = counted.filter((task) => task.status === "working").length;
  const running = facts.filter((f) => !f.archived && LIVE.has(f.status)).length;
  const p0Left = counted.filter(
    (task) => task.priority === "P0" && task.status !== "done",
  ).length;
  const releases = board.timeline.filter((e) => e.kind === "release").length;
  const goal = batch.goal ?? (stream ? board.mission : undefined);
  const state = health(theme, board, tasks, att, drift);

  const summary = [
    stream ? `本周期完成 ${done} 项` : `${done}/${counted.length} 完成`,
    stream && releases ? `发布 ${releases} 次` : null,
    stream && open.length
      ? `${open.length} 项在推进${carried ? `（${carried} 项上周期带入）` : ""}`
      : null,
    !stream && p0Left ? `P0 剩 ${p0Left}` : null,
    att.asks.length ? `${att.asks.length} 项等你决定` : null,
    att.reviews.length ? `${att.reviews.length} 项可复核` : null,
    att.waiting.length ? `${att.waiting.length} 条等控制台处理` : null,
    waiting ? `${waiting} 项在等` : null,
    running ? `${running} 个 agent 在跑` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <View style={{ marginBottom: SPACE.xl, gap: SPACE.sm }}>
      <View
        style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: SPACE.xs,
            paddingHorizontal: SPACE.sm,
            paddingVertical: 2,
            borderRadius: 10,
            backgroundColor: tint(state.color, c, 1.3),
          }}
        >
          <View
            style={{
              width: 6,
              height: 6,
              borderRadius: 3,
              backgroundColor: state.color,
            }}
          />
          <Text style={[t.meta, { color: state.color, fontWeight: "600" }]}>
            {state.label}
          </Text>
        </View>
        <View style={{ flex: 1 }} />
        <Text style={[t.meta, { color: c.foregroundMuted }]}>
          {stream
            ? `本周期 ${periodLabel(batch)}`
            : batch.status === "finished"
              ? `历时 ${elapsed(batch.startedAt, batch.finishedAt)}`
              : `已 ${elapsed(batch.startedAt)}`}
          {" · "}
          {ago(board.updatedAt)}更新
        </Text>
      </View>
      <Text
        style={[
          t.title,
          {
            color: c.foreground,
            fontSize: (t.title.fontSize ?? 16) + 2,
            lineHeight: Math.round(((t.title.fontSize ?? 16) + 2) * 1.3),
          },
        ]}
      >
        {batch.title}
      </Text>
      {goal && !focus ? (
        <Clamp lines={2} style={[t.body, { color: c.foregroundMuted }]}>
          {goal}
        </Clamp>
      ) : null}
      {focus ? (
        <Text style={[t.body, { color: c.foreground }]}>{summary}</Text>
      ) : (
        <StatStrip
          theme={theme}
          items={[
            stream
              ? { label: "本周期完成", value: String(done) }
              : {
                  label: "完成",
                  value: `${done}/${counted.length}`,
                  ratio: counted.length ? done / counted.length : 0,
                },
            stream && releases
              ? { label: "发布", value: String(releases) }
              : null,
            { label: "进行中", value: String(moving) },
            waiting
              ? {
                  label: "在等",
                  value: String(waiting),
                  color: c.statusWarning,
                }
              : null,
            { label: "agent 在跑", value: String(running) },
            att.reviews.length
              ? {
                  label: "可复核",
                  value: String(att.reviews.length),
                  color: c.accent,
                }
              : null,
            att.waiting.length
              ? { label: "等控制台处理", value: String(att.waiting.length) }
              : null,
            !stream && p0Left && p0Left < counted.length - done
              ? {
                  label: "P0 未完成",
                  value: String(p0Left),
                  color: c.statusDanger,
                }
              : null,
          ]}
        />
      )}
      {!focus ? (
        wide ? (
          <MilestoneSteps
            theme={theme}
            milestones={batch.milestones}
            tasks={tasks}
          />
        ) : (
          <MilestoneStrip theme={theme} milestones={batch.milestones} />
        )
      ) : null}
      {!focus ? <RunCheck theme={theme} drift={drift} /> : null}
      {batch.status === "finished" ? (
        <Card
          theme={theme}
          tone={c.statusSuccess}
          style={{ marginTop: SPACE.sm, marginBottom: 0, gap: SPACE.sm }}
        >
          <Clamp lines={4} style={[t.body, { color: c.foreground }]}>
            {batch.outcome}
          </Clamp>
          {batch.finishNotes ? (
            <Clamp lines={3} style={[t.meta, { color: c.foregroundMuted }]}>
              收口说明：{batch.finishNotes}
            </Clamp>
          ) : null}
        </Card>
      ) : null}
    </View>
  );
}

type Stat = { label: string; value: string; color?: string; ratio?: number };

/** Key numbers as a row of small blocks: the eye lands on numbers, not on a sentence. */
function StatStrip({ theme, items }: { theme: Theme; items: (Stat | null)[] }) {
  const t = type(theme);
  const c = theme.colors;
  const shown = items.filter((item): item is Stat => item !== null);
  return (
    <View
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignSelf: "flex-start",
        maxWidth: "100%",
        marginTop: SPACE.sm,
        borderRadius: RADIUS.lg,
        backgroundColor: c.surface1,
        ...raised(c),
      }}
    >
      {shown.map((item, index) => (
        <View
          key={item.label}
          style={{
            paddingHorizontal: SPACE.lg,
            paddingVertical: SPACE.md,
            gap: 2,
            minWidth: 96,
            borderLeftWidth: index ? 1 : 0,
            borderLeftColor: c.border,
          }}
        >
          <Text
            style={[
              t.title,
              {
                color: item.color ?? c.foreground,
                fontSize: (t.title.fontSize ?? 16) + 4,
                lineHeight: Math.round(((t.title.fontSize ?? 16) + 4) * 1.2),
              },
            ]}
          >
            {item.value}
          </Text>
          <Text style={[t.meta, { color: c.foregroundMuted }]}>
            {item.label}
          </Text>
          {item.ratio !== undefined ? (
            <View
              style={{
                height: 3,
                borderRadius: 2,
                backgroundColor: c.surface2,
                overflow: "hidden",
                marginTop: 2,
              }}
            >
              <View
                style={{
                  width: `${Math.round(item.ratio * 100)}%`,
                  height: 3,
                  backgroundColor: c.statusSuccess,
                }}
              />
            </View>
          ) : null}
        </View>
      ))}
    </View>
  );
}

/** Wide screens: milestones as labeled steps, with linked-task progress under each. */
function MilestoneSteps({
  theme,
  milestones,
  tasks,
}: {
  theme: Theme;
  milestones: Milestone[];
  tasks: Task[];
}) {
  const t = type(theme);
  const c = theme.colors;
  const steps = milestones.filter((m) => m.status !== "dropped");
  if (!steps.length) return null;
  const next = steps.find((m) => m.status === "pending");
  return (
    <View style={{ flexDirection: "row", marginTop: SPACE.md }}>
      {steps.map((m, index) => {
        const reached = m.status === "reached";
        const missed = m.status === "missed";
        const current = m.id === next?.id;
        const color = reached
          ? c.statusSuccess
          : missed
            ? c.statusDanger
            : current
              ? c.accent
              : c.foregroundMuted;
        const linked = tasks.filter((task) => m.taskIds.includes(task.id));
        const doneCount = linked.filter(
          (task) => task.status === "done",
        ).length;
        return (
          <View key={m.id} style={{ flex: 1, minWidth: 0, gap: SPACE.xs }}>
            <View style={{ flexDirection: "row", alignItems: "center" }}>
              <View
                style={{
                  width: 12,
                  height: 12,
                  borderRadius: 6,
                  borderWidth: 2,
                  borderColor: color,
                  backgroundColor:
                    reached || missed
                      ? color
                      : current
                        ? tint(c.accent, c, 1.5)
                        : "transparent",
                }}
              />
              {index < steps.length - 1 ? (
                <View
                  style={{
                    flex: 1,
                    height: 2,
                    marginHorizontal: SPACE.xs,
                    backgroundColor: reached ? c.statusSuccess : c.surface2,
                  }}
                />
              ) : null}
            </View>
            <View style={{ paddingRight: SPACE.md, gap: 1 }}>
              <Text
                numberOfLines={2}
                style={[
                  t.meta,
                  {
                    color:
                      current || reached ? c.foreground : c.foregroundMuted,
                    fontWeight: current ? "600" : "400",
                  },
                ]}
              >
                {m.title}
              </Text>
              <Text style={[t.meta, { color: c.foregroundMuted }]}>
                {reached
                  ? `已达成${m.reachedAt ? ` · ${when(m.reachedAt)}` : ""}`
                  : missed
                    ? "未达成"
                    : linked.length
                      ? `任务 ${doneCount}/${linked.length}`
                      : current
                        ? "进行中"
                        : "未开始"}
              </Text>
            </View>
          </View>
        );
      })}
    </View>
  );
}

/** Board-vs-reality notes. Not the user's to-do: one quiet line, warnings first. */
function RunCheck({ theme, drift }: { theme: Theme; drift: Drift[] }) {
  const [open, setOpen] = useState(false);
  const t = type(theme);
  const c = theme.colors;
  if (!drift.length) return null;
  const warn = drift.filter((d) => driftSeverity(d.kind) === "warn");
  const sorted = [
    ...warn,
    ...drift.filter((d) => driftSeverity(d.kind) !== "warn"),
  ];
  return (
    <View>
      <Disclosure
        theme={theme}
        icon="ScanSearch"
        text={`运行核对 ${drift.length}${warn.length ? ` · ${warn.length} 项需要你留意` : " · 控制台会处理"}`}
        open={open}
        onPress={() => setOpen((v) => !v)}
        color={warn.length ? c.statusWarning : undefined}
      />
      {open ? (
        <View
          style={{
            gap: SPACE.xs,
            paddingLeft: SPACE.xl + SPACE.xs,
            paddingBottom: SPACE.xs,
          }}
        >
          {sorted.map((item, index) => (
            <Text
              key={index}
              style={[
                t.body,
                {
                  color:
                    driftSeverity(item.kind) === "warn"
                      ? c.foreground
                      : c.foregroundMuted,
                },
              ]}
            >
              {item.text}
            </Text>
          ))}
        </View>
      ) : null}
    </View>
  );
}

// ---- Needs you: only what the user can act on now; submitted answers shrink to receipts ----

function ActionCenter(props: { theme: Theme; board: Board; att: Attention }) {
  const rest = <DecisionCenter {...props} />;
  if (!props.att.chat) return rest;
  return (
    <>
      <ChatAskCard theme={props.theme} ask={props.att.chat} />
      {rest}
    </>
  );
}

/** The console asked in chat without opening an ask: say so, and say where to answer. */
function ChatAskCard({
  theme,
  ask,
}: {
  theme: Theme;
  ask: { at: string; text: string };
}) {
  const t = type(theme);
  const c = theme.colors;
  return (
    <Card
      theme={theme}
      style={{
        borderLeftWidth: 3,
        borderLeftColor: c.statusWarning,
        gap: SPACE.sm,
      }}
    >
      <SectionTitle
        theme={theme}
        icon="MessageCircle"
        title="控制台在聊天里问你"
        color={c.statusWarning}
      />
      <QuestionText theme={theme} text={ask.text} />
      <Text style={[t.meta, { color: c.foregroundMuted }]}>
        {when(ask.at)} · 这条没有登记到看板，请到控制台聊天里回复
      </Text>
    </Card>
  );
}

function DecisionCenter({
  theme,
  board,
  att,
}: {
  theme: Theme;
  board: Board;
  att: Attention;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [showReviews, setShowReviews] = useState(false);
  const [showWaiting, setShowWaiting] = useState(false);
  const t = type(theme);
  const c = theme.colors;
  const planning = board.batch!.status === "planning";
  const actionable = att.asks.length + att.reviews.length;
  if (!actionable && !att.drafted.length && !att.waiting.length) {
    if (!planning) return null;
    return (
      <Card theme={theme}>
        <Text style={[t.body, { color: c.foregroundMuted }]}>
          开局对齐中：等控制台提出开局问题，或直接开始调度。
        </Text>
      </Card>
    );
  }
  const current = att.asks.find((d) => d.id === openId) ?? att.asks[0];
  const tone = att.asks.some((d) => d.blocking)
    ? c.statusDanger
    : c.statusWarning;
  const onlyWaiting = !actionable && !att.drafted.length;

  if (onlyWaiting) {
    return (
      <Card theme={theme} style={{ paddingVertical: SPACE.sm }}>
        <Disclosure
          theme={theme}
          icon="Hourglass"
          text={`已提交 ${att.waiting.length} 条，等控制台处理${planning ? "后开始调度" : ""}`}
          open={showWaiting}
          onPress={() => setShowWaiting((v) => !v)}
          color={c.foreground}
        />
        {showWaiting
          ? att.waiting.map(({ decision, input }) => (
              <ReceiptRow
                key={decision.id}
                theme={theme}
                board={board}
                decision={decision}
                input={input}
              />
            ))
          : null}
      </Card>
    );
  }

  return (
    <Card
      theme={theme}
      style={
        att.asks.length
          ? { borderLeftWidth: 3, borderLeftColor: tone }
          : undefined
      }
    >
      <SectionTitle
        theme={theme}
        icon="Inbox"
        title="需要你"
        color={att.asks.length ? tone : undefined}
        count={actionable ? String(actionable) : undefined}
      />
      {att.asks.length ? (
        <Text
          style={[t.meta, { color: c.foregroundMuted, marginBottom: SPACE.md }]}
        >
          {planning
            ? "开局对齐：答完这些问题，控制台再派人实施。"
            : "控制台在等你决定，其余工作照常推进。"}
          {att.asks.length > 1 ? ` 共 ${att.asks.length} 题。` : ""}
        </Text>
      ) : null}
      <View style={{ gap: SPACE.sm }}>
        {att.asks.map((d) =>
          d.id === current?.id ? (
            <DecisionBlock
              key={d.id}
              theme={theme}
              board={board}
              decision={d}
            />
          ) : (
            <Row
              key={d.id}
              theme={theme}
              onPress={() => setOpenId(d.id)}
              style={{ paddingVertical: SPACE.sm, paddingHorizontal: SPACE.xs }}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: SPACE.sm,
                }}
              >
                <Icon name="CircleHelp" size={14} color={c.foregroundMuted} />
                <Text style={[t.meta, { color: c.foregroundMuted }]}>
                  {[d.id, d.taskId].filter(Boolean).join(" · ")}
                </Text>
                <Text
                  numberOfLines={1}
                  style={[t.body, { flex: 1, color: c.foreground }]}
                >
                  {leadSentence(d.question)}
                </Text>
                <Icon name="ChevronRight" size={14} color={c.foregroundMuted} />
              </View>
            </Row>
          ),
        )}
      </View>
      {att.drafted.length || att.waiting.length ? (
        <View
          style={{ marginTop: att.asks.length ? SPACE.md : 0, gap: SPACE.xxs }}
        >
          {att.drafted.map(({ decision, input }) => (
            <ReceiptRow
              key={decision.id}
              theme={theme}
              board={board}
              decision={decision}
              input={input}
            />
          ))}
          {att.waiting.map(({ decision, input }) => (
            <ReceiptRow
              key={decision.id}
              theme={theme}
              board={board}
              decision={decision}
              input={input}
            />
          ))}
        </View>
      ) : null}
      {att.reviews.length ? (
        <View style={{ marginTop: SPACE.sm }}>
          <Disclosure
            theme={theme}
            icon="ListTodo"
            text={`${att.reviews.length} 项控制台已决定，可复核（已按此推进）`}
            open={showReviews}
            onPress={() => setShowReviews((v) => !v)}
            color={c.foreground}
          />
          {showReviews ? (
            <View style={{ gap: SPACE.md, marginTop: SPACE.xs }}>
              {att.reviews.map((d, index) => (
                <ReviewRow
                  key={d.id}
                  theme={theme}
                  board={board}
                  decision={d}
                  first={index === 0}
                />
              ))}
            </View>
          ) : null}
        </View>
      ) : null}
    </Card>
  );
}

/** The question up to its first "？" when that comes early; otherwise the whole text. */
function leadSentence(question: string): string {
  const match = /[？?]/.exec(question);
  return match && match.index < 60
    ? question.slice(0, match.index + 1)
    : question;
}

/** Question text: an early first question sentence in bold, the rest in body weight. Nothing is hidden. */
function QuestionText({ theme, text }: { theme: Theme; text: string }) {
  const t = type(theme);
  const c = theme.colors;
  const lead = leadSentence(text);
  const rest = text.slice(lead.length).trim();
  if (lead.length < text.length && rest) {
    return (
      <View style={{ gap: SPACE.xs }}>
        <Text style={[t.label, { color: c.foreground, fontWeight: "600" }]}>
          {lead}
        </Text>
        <Text style={[t.body, { color: c.foreground }]}>{rest}</Text>
      </View>
    );
  }
  return (
    <Text
      style={[
        text.length > 40 ? t.body : t.label,
        { color: c.foreground, fontWeight: text.length > 40 ? "400" : "600" },
      ]}
    >
      {text}
    </Text>
  );
}

function useDraft(consoleId: string) {
  const draft = useRpc(inputDraftRpc);
  const toast = useToast();
  return async (input: {
    kind: UserInput["kind"];
    taskId?: string;
    decisionId?: string;
    text: string;
  }): Promise<boolean> => {
    try {
      await draft({ consoleId, ...input });
      return true;
    } catch (error) {
      toast.show(error instanceof Error ? error.message : String(error), {
        variant: "error",
      });
      return false;
    }
  };
}

function DecisionBlock({
  theme,
  board,
  decision,
}: {
  theme: Theme;
  board: Board;
  decision: Decision;
}) {
  const addDraft = useDraft(board.consoleId);
  const [own, setOwn] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const t = type(theme);
  const c = theme.colors;
  const meta = [
    decision.id,
    decision.taskId,
    decision.phase === "kickoff" ? "开局" : null,
    decision.blocking ? "阻塞中" : null,
    when(decision.createdAt),
  ]
    .filter(Boolean)
    .join(" · ");
  const answer = async (text: string) => {
    if (busy) return false;
    setBusy(true);
    const ok = await addDraft({
      kind: "answer",
      decisionId: decision.id,
      taskId: decision.taskId,
      text,
    });
    setBusy(false);
    return ok;
  };
  return (
    <View style={{ gap: SPACE.md }}>
      <View style={{ gap: SPACE.xs }}>
        <Text
          style={[
            t.meta,
            { color: decision.blocking ? c.statusDanger : c.foregroundMuted },
          ]}
        >
          {meta}
        </Text>
        <QuestionText theme={theme} text={decision.question} />
      </View>
      <View style={{ gap: SPACE.xs }}>
        {decision.options.map((option) => {
          const recommended = option.key === decision.recommend;
          return (
            <Row
              key={option.key}
              theme={theme}
              onPress={
                busy
                  ? undefined
                  : () => void answer(`选 ${option.key}：${option.label}`)
              }
              style={{
                padding: SPACE.md,
                borderRadius: RADIUS.md,
                borderWidth: 1,
                borderColor: recommended
                  ? withAlphaSafe(c.accent, 0.5, c.border)
                  : c.border,
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  gap: SPACE.sm,
                  alignItems: "flex-start",
                }}
              >
                <View style={{ paddingTop: 2 }}>
                  <Icon
                    name="Circle"
                    size={14}
                    color={recommended ? c.accent : c.foregroundMuted}
                  />
                </View>
                <View style={{ flex: 1, gap: 2 }}>
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: SPACE.sm,
                      flexWrap: "wrap",
                    }}
                  >
                    <Text
                      style={[
                        t.body,
                        {
                          flexShrink: 1,
                          color: c.foreground,
                          fontWeight: "500",
                        },
                      ]}
                    >
                      {option.label}
                    </Text>
                    {recommended ? (
                      <Chip theme={theme} label="推荐" color={c.accent} />
                    ) : null}
                  </View>
                  {option.consequence ? (
                    <Text style={[t.meta, { color: c.foregroundMuted }]}>
                      {option.consequence}
                    </Text>
                  ) : null}
                </View>
              </View>
            </Row>
          );
        })}
      </View>
      {own === null ? (
        <Text
          accessibilityRole="button"
          onPress={() => setOwn("")}
          style={[
            t.meta,
            { color: c.foregroundMuted, paddingVertical: SPACE.xs },
          ]}
        >
          都不合适？自己写答复
        </Text>
      ) : (
        <InlineComposer
          theme={theme}
          value={own}
          onChange={setOwn}
          placeholder="你的答复"
          onSubmit={() =>
            void answer(own).then((ok) => {
              if (ok) setOwn(null);
            })
          }
        />
      )}
    </View>
  );
}

/** One line per answered or corrected decision: what you chose and whether it is sent. */
function ReceiptRow({
  theme,
  board,
  decision,
  input,
}: {
  theme: Theme;
  board: Board;
  decision: Decision;
  input: UserInput;
}) {
  const discard = useRpc(inputDiscardRpc);
  const [open, setOpen] = useState(false);
  const t = type(theme);
  const c = theme.colors;
  const draft = input.status === "draft";
  const verb = input.kind === "correct" ? "更正" : "答复";
  return (
    <View>
      <Row
        theme={theme}
        onPress={() => setOpen((v) => !v)}
        style={{ paddingVertical: SPACE.sm, paddingHorizontal: SPACE.xs }}
      >
        <View
          style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}
        >
          <Icon
            name={draft ? "CircleDot" : "CircleCheck"}
            size={14}
            color={draft ? c.foregroundMuted : c.statusSuccess}
          />
          <Text
            numberOfLines={1}
            style={[t.body, { flex: 1, color: c.foreground }]}
          >
            <Text style={{ color: c.foregroundMuted }}>
              {[decision.id, decision.taskId].filter(Boolean).join(" · ")}{" "}
              {verb}：
            </Text>
            {input.text}
          </Text>
          <Text style={[t.meta, { color: c.foregroundMuted }]}>
            {draft
              ? "待发送"
              : input.status === "sent"
                ? "已提交"
                : "控制台已收到"}
          </Text>
          {draft ? (
            <Text
              accessibilityRole="button"
              onPress={() =>
                void discard({ consoleId: board.consoleId, id: input.id })
              }
              style={[
                t.meta,
                {
                  color: c.accent,
                  paddingHorizontal: SPACE.xs,
                  paddingVertical: SPACE.xs,
                },
              ]}
            >
              改选
            </Text>
          ) : null}
        </View>
      </Row>
      {open ? (
        <View
          style={{
            paddingLeft: SPACE.xl + SPACE.xs,
            paddingBottom: SPACE.sm,
            gap: SPACE.xs,
          }}
        >
          <Text style={[t.body, { color: c.foregroundMuted }]}>
            {decision.question}
          </Text>
          {input.reply ? (
            <Text style={[t.body, { color: c.foreground }]}>
              控制台：{input.reply}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function ReviewRow({
  theme,
  board,
  decision,
  first,
}: {
  theme: Theme;
  board: Board;
  decision: Decision;
  first: boolean;
}) {
  const addDraft = useDraft(board.consoleId);
  const confirm = useRpc(reviewConfirmRpc);
  const toast = useToast();
  const [correcting, setCorrecting] = useState(false);
  const [text, setText] = useState("");
  const t = type(theme);
  const c = theme.colors;
  return (
    <View
      style={{
        gap: SPACE.xs,
        paddingTop: first ? 0 : SPACE.md,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: c.border,
      }}
    >
      <Text style={[t.meta, { color: c.foregroundMuted }]}>
        {[
          decision.id,
          decision.taskId,
          decision.verdict === "assumed" ? "开局未答复，按推荐执行" : null,
        ]
          .filter(Boolean)
          .join(" · ")}
      </Text>
      <QuestionText theme={theme} text={decision.question} />
      <View
        style={{
          flexDirection: "row",
          gap: SPACE.xs,
          alignItems: "flex-start",
        }}
      >
        <View style={{ paddingTop: 2 }}>
          <Icon name="CornerDownRight" size={13} color={c.foregroundMuted} />
        </View>
        <Text
          style={[t.body, { flex: 1, color: c.foreground, fontWeight: "600" }]}
        >
          {decision.chosen ?? decision.recommend}
        </Text>
      </View>
      {decision.impact ? (
        <Text style={[t.meta, { color: c.foreground }]}>
          改回代价：{decision.impact}
        </Text>
      ) : null}
      {decision.reason ? (
        <Clamp lines={2} style={[t.meta, { color: c.foregroundMuted }]}>
          理由：{decision.reason}
        </Clamp>
      ) : null}
      {correcting ? (
        <InlineComposer
          theme={theme}
          value={text}
          onChange={setText}
          placeholder="应该怎么改？"
          onSubmit={() =>
            void addDraft({
              kind: "correct",
              decisionId: decision.id,
              taskId: decision.taskId,
              text,
            }).then((ok) => {
              if (!ok) return;
              setText("");
              setCorrecting(false);
            })
          }
        />
      ) : (
        <View
          style={{ flexDirection: "row", gap: SPACE.sm, marginTop: SPACE.xs }}
        >
          <Button
            theme={theme}
            icon="Check"
            tone={c.statusSuccess}
            label="确认此决定"
            onPress={async () => {
              try {
                await confirm({ consoleId: board.consoleId, id: decision.id });
              } catch (error) {
                toast.show(
                  error instanceof Error ? error.message : String(error),
                  { variant: "error" },
                );
              }
            }}
          />
          <Button
            theme={theme}
            icon="PenLine"
            label="写更正"
            onPress={() => setCorrecting(true)}
          />
        </View>
      )}
    </View>
  );
}

const withAlphaSafe = (color: string, alpha: number, fallback: string) =>
  withAlpha(color, alpha) ?? fallback;

// ---- Tasks: one icon, one title, one gray line ----

const ACTIVE_ORDER = ["blocked", "waiting_user", "working", "waiting_external"];
const TICKET = /[A-Z][A-Z0-9]+-\d+/g;
const TERMINAL = new Set(["done", "moved_out", "dropped"]);

/** The other open task this one waits for: its blocker names that task's id or ticket key. */
function waitsOn(task: Task, open: Task[]): Task | undefined {
  if (!["blocked", "waiting_external", "waiting_user", "queued"].includes(task.status)) return undefined;
  const text = task.blocker ?? "";
  if (!text.trim()) return undefined;
  const own: string[] = [...(task.title.match(TICKET) ?? [])];
  return open.find((other) => {
    if (other.id === task.id) return false;
    if (new RegExp(`(^|[^A-Za-z0-9])${other.id}([^0-9]|$)`).test(text)) return true;
    return (other.title.match(TICKET) ?? []).some((key) => !own.includes(key) && text.includes(key));
  });
}

/** Follower task id → the task it waits for, only when that task waits on nobody itself. */
function followerMap(open: Task[]) {
  const map = new Map<string, string>();
  for (const task of open) {
    const lead = waitsOn(task, open);
    if (lead && !waitsOn(lead, open)) map.set(task.id, lead.id);
  }
  return map;
}

/** "Current work": each moving task as its own card; tasks waiting on it ride along inside its card. */
function TaskCard({
  theme,
  tasks,
  facts,
  onOpen,
  stream,
  selectedId,
}: {
  theme: Theme;
  tasks: Task[];
  facts: ChildFact[];
  onOpen: (id: string) => void;
  stream: boolean;
  selectedId: string | null;
}) {
  const [showQueued, setShowQueued] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const [showOut, setShowOut] = useState(false);
  const open = tasks.filter((task) => !TERMINAL.has(task.status));
  const followers = followerMap(open);
  const active = open
    .filter((task) => ACTIVE_ORDER.includes(task.status) && !followers.has(task.id))
    .sort((a, b) => ACTIVE_ORDER.indexOf(a.status) - ACTIVE_ORDER.indexOf(b.status));
  const queued = open.filter((task) => task.status === "queued" && !followers.has(task.id));
  const done = tasks.filter((task) => task.status === "done");
  const out = tasks.filter((task) => task.status === "moved_out" || task.status === "dropped");
  const t = type(theme);
  const c = theme.colors;
  const mine = (task: Task) => facts.filter((f) => f.taskId === task.id);
  const total = tasks.length - out.length;
  return (
    <View style={{ marginBottom: SPACE.md }}>
      <View style={{ paddingHorizontal: SPACE.xs, marginBottom: SPACE.sm }}>
        <SectionTitle
          theme={theme}
          icon="Activity"
          title="当前推进"
          count={stream ? (active.length ? String(active.length) : undefined) : `完成 ${done.length}/${total}`}
        />
      </View>
      {active.length ? (
        active.map((task) => (
          <ActiveTaskCard
            key={task.id}
            theme={theme}
            task={task}
            facts={mine(task)}
            followers={open.filter((f) => followers.get(f.id) === task.id)}
            onOpen={onOpen}
            selected={selectedId === task.id}
          />
        ))
      ) : (
        <Card theme={theme}>
          <Text style={[t.body, { color: c.foregroundMuted }]}>
            {queued.length ? "没有在推进的任务，下面的任务在排队。" : "没有进行中的任务。"}
          </Text>
        </Card>
      )}
      {queued.length || done.length || out.length ? (
        <Card theme={theme} style={{ paddingHorizontal: SPACE.sm, paddingVertical: SPACE.xs }}>
          {queued.length ? (
            <>
              <Disclosure
                theme={theme}
                icon="Circle"
                text={`${queued.length} 项排队中`}
                open={showQueued || !active.length}
                onPress={() => setShowQueued((v) => !v)}
                color={c.foreground}
              />
              {showQueued || !active.length
                ? queued.map((task) => <TaskRow key={task.id} theme={theme} task={task} facts={mine(task)} onOpen={onOpen} />)
                : null}
            </>
          ) : null}
          {done.length ? (
            <>
              <Disclosure
                theme={theme}
                icon="CircleCheck"
                color={c.statusSuccess}
                text={`${stream ? "本周期 " : ""}${done.length} 项已完成`}
                open={showDone}
                onPress={() => setShowDone((v) => !v)}
              />
              {showDone ? done.map((task) => <TaskRow key={task.id} theme={theme} task={task} facts={mine(task)} onOpen={onOpen} />) : null}
            </>
          ) : null}
          {out.length ? (
            <>
              <Disclosure
                theme={theme}
                icon="CornerUpRight"
                text={`${out.length} 项${stream ? "已移出" : "移出本批"}`}
                open={showOut}
                onPress={() => setShowOut((v) => !v)}
              />
              {showOut ? out.map((task) => <TaskRow key={task.id} theme={theme} task={task} facts={mine(task)} onOpen={onOpen} />) : null}
            </>
          ) : null}
        </Card>
      ) : null}
    </View>
  );
}

const SUMMARY_LINES = 14;

/** The console's rundown of a task, Markdown; long ones fold after SUMMARY_LINES lines. */
function TaskSummary({ theme, task, fold }: { theme: Theme; task: Task; fold: boolean }) {
  const [all, setAll] = useState(false);
  const t = type(theme);
  const c = theme.colors;
  if (!task.summary) return null;
  const lines = task.summary.trim().split("\n");
  const cut = fold && !all && lines.length > SUMMARY_LINES + 2;
  return (
    <View style={{ gap: SPACE.xs }}>
      <Text style={[t.meta, { color: c.foregroundMuted }]}>进展摘要 · {when(task.summaryAt ?? task.updatedAt)} 更新</Text>
      <Markdown>{cut ? lines.slice(0, SUMMARY_LINES).join("\n") : task.summary}</Markdown>
      {cut || all ? (
        <Pressable accessibilityRole="button" onPress={() => setAll((v) => !v)} hitSlop={6}>
          <Text style={[t.meta, { color: c.accent }]}>{all ? "收起" : `展开全部（还有 ${lines.length - SUMMARY_LINES} 行）`}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

type Step = { at: string; who: string; text: string; fresh: boolean };

/** What moved on a task, newest first: sub-agent reports and console evidence. */
function stepsOf(task: Task): Step[] {
  const reports = task.reports
    .filter((r) => !r.text.startsWith("提交产物"))
    .map((r) => ({ at: r.at, who: "子 agent", text: r.text, fresh: r.at > task.reviewedAt }));
  const evidence = task.evidence.map((e) => ({ at: e.at, who: "控制台", text: e.text, fresh: false }));
  return [...reports, ...evidence].sort((a, b) => b.at.localeCompare(a.at));
}

/** One line per step: time, source, the step's headline. A glance at the trail without opening the task. */
function StepTrail({ theme, steps, more, onMore }: { theme: Theme; steps: Step[]; more: number; onMore: () => void }) {
  const t = type(theme);
  const c = theme.colors;
  if (!steps.length) return null;
  return (
    <View style={{ gap: SPACE.xs }}>
      {steps.map((s, i) => (
        <View key={`${s.at}-${i}`} style={{ flexDirection: "row", gap: SPACE.md, alignItems: "flex-start" }}>
          <Text style={[t.meta, { width: 40, color: c.foregroundMuted, paddingTop: 1 }]}>{clock(s.at)}</Text>
          <View style={{ width: 6, height: 6, borderRadius: 3, marginTop: 7, backgroundColor: s.fresh ? c.statusWarning : c.foregroundMuted, opacity: s.fresh ? 1 : 0.5 }} />
          <Text numberOfLines={1} style={[t.body, { flex: 1, color: i === 0 ? c.foreground : c.foregroundMuted }]}>
            {splitSummary(s.text).title}
          </Text>
          <Text style={[t.meta, { color: c.foregroundMuted, paddingTop: 1 }]}>{s.who}</Text>
        </View>
      ))}
      {more > 0 ? (
        <Pressable accessibilityRole="button" onPress={onMore} hitSlop={6} style={{ paddingLeft: 40 + SPACE.md + 6 + SPACE.md }}>
          <Text style={[t.meta, { color: c.accent }]}>查看全部推进记录（还有 {more} 条）</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const TRAIL = 4;

function ActiveTaskCard({
  theme,
  task,
  facts,
  followers,
  onOpen,
  selected,
}: {
  theme: Theme;
  task: Task;
  facts: ChildFact[];
  followers: Task[];
  onOpen: (id: string) => void;
  selected: boolean;
}) {
  const t = type(theme);
  const c = theme.colors;
  const live = facts.filter((f) => !f.archived);
  const running = live.filter((f) => LIVE.has(f.status));
  const permission = live.some((f) => f.attention === "permission");
  const steps = stepsOf(task);
  const unregistered = steps.filter((s) => s.fresh).length;
  const waiting = ["blocked", "waiting_user", "waiting_external"].includes(task.status);
  const tone = task.status === "blocked" ? c.statusDanger : waiting ? c.statusWarning : undefined;
  // With a summary, the trail shows what came after it; without one, the newest step leads.
  const after = task.summary ? steps.filter((s) => s.at > (task.summaryAt ?? "")) : steps.slice(1);
  const lead = task.summary ? undefined : steps[0];
  const trail = after.slice(0, TRAIL);
  const agents = permission
    ? "子 agent 等权限"
    : running.length
      ? `${running.length} 个子 agent 在跑`
      : live.length
        ? `${live.length} 个子 agent 空闲`
        : "没有开着的子 agent";
  return (
    <Card
      theme={theme}
      style={{
        gap: SPACE.lg,
        ...(selected ? { borderColor: c.accent } : {}),
        ...(tone ? { borderLeftWidth: 3, borderLeftColor: tone } : {}),
      }}
    >
      {/* Only the header and footer open the detail, so links in the summary stay tappable. */}
      <Pressable
        accessibilityRole="button"
        onPress={() => onOpen(task.id)}
        style={({ pressed }) => ({ gap: SPACE.xs, opacity: pressed ? 0.7 : 1 })}
      >
        <View style={{ flexDirection: "row", gap: SPACE.sm, alignItems: "flex-start" }}>
          <View style={{ paddingTop: 3 }}>
            <StatusIcon theme={theme} status={task.status} />
          </View>
          <Text numberOfLines={2} style={[t.title, { flex: 1, color: c.foreground }]}>
            {task.title}
          </Text>
          {task.priority === "P0" ? (
            <Text style={[t.meta, { color: c.statusDanger, fontWeight: "600", paddingTop: 4 }]}>P0</Text>
          ) : null}
          <Text style={[t.meta, { color: tone ?? c.foregroundMuted, paddingTop: 4 }]}>{STATUS_LABELS[task.status]}</Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.md, paddingLeft: 22, flexWrap: "wrap" }}>
          <StageChip theme={theme} stage={task.stage} done={false} />
          <Text style={[t.meta, { color: c.foregroundMuted }]}>{task.id} · 更新于 {when(task.updatedAt)}</Text>
        </View>
      </Pressable>
      {task.summary ? <TaskSummary theme={theme} task={task} fold /> : null}
      {lead ? (
        <View style={{ gap: SPACE.xxs }}>
          <Text style={[t.meta, { color: c.foregroundMuted }]}>
            最新进展 · {when(lead.at)} · {lead.who}
            {unregistered ? <Text style={{ color: c.statusWarning }}>{`  ${unregistered} 条待控制台登记`}</Text> : null}
          </Text>
          <Brief theme={theme} text={lead.text} titleStyle={[t.label, { color: c.foreground }]} />
        </View>
      ) : null}
      {trail.length ? (
        <View style={{ gap: SPACE.xs }}>
          <Text style={[t.meta, { color: c.foregroundMuted }]}>
            {task.summary ? "摘要之后" : "此前"}
            {task.summary && unregistered ? <Text style={{ color: c.statusWarning }}>{`  ${unregistered} 条待控制台登记`}</Text> : null}
          </Text>
          <StepTrail theme={theme} steps={trail} more={after.length - trail.length} onMore={() => onOpen(task.id)} />
        </View>
      ) : null}
      {task.blocker ? (
        <View style={{ gap: 2 }}>
          <Text style={[t.meta, { color: tone ?? c.foregroundMuted }]}>在等</Text>
          <Clamp lines={2} style={[t.body, { color: c.foreground }]}>
            {task.blocker}
          </Clamp>
        </View>
      ) : null}
      {task.next && !task.summary ? (
        <View style={{ gap: 2 }}>
          <Text style={[t.meta, { color: c.foregroundMuted }]}>下一步</Text>
          <Clamp lines={2} style={[t.body, { color: c.foregroundMuted }]}>
            {task.next}
          </Clamp>
        </View>
      ) : null}
      {followers.length ? (
        <View style={{ gap: SPACE.xxs, borderTopWidth: 1, borderTopColor: c.border, paddingTop: SPACE.md }}>
          <Text style={[t.meta, { color: c.foregroundMuted }]}>等这件完成后接着做</Text>
          {followers.map((f) => (
            <Pressable
              key={f.id}
              accessibilityRole="button"
              onPress={() => onOpen(f.id)}
              style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: SPACE.sm, paddingVertical: SPACE.xxs, opacity: pressed ? 0.7 : 1 })}
            >
              <Icon name="CornerDownRight" size={12} color={c.foregroundMuted} />
              <Text numberOfLines={1} style={[t.body, { flex: 1, color: c.foregroundMuted }]}>
                {f.id} {f.title}
              </Text>
              {f.priority === "P0" ? <Text style={[t.meta, { color: c.foregroundMuted }]}>P0</Text> : null}
              <Icon name="ChevronRight" size={12} color={c.foregroundMuted} />
            </Pressable>
          ))}
        </View>
      ) : null}
      <Pressable
        accessibilityRole="button"
        onPress={() => onOpen(task.id)}
        style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: SPACE.sm, flexWrap: "wrap", opacity: pressed ? 0.7 : 1 })}
      >
        <Icon name="Bot" size={12} color={permission ? c.statusWarning : running.length ? c.statusSuccess : c.foregroundMuted} />
        <Text style={[t.meta, { color: permission ? c.statusWarning : running.length ? c.statusSuccess : c.foregroundMuted }]}>{agents}</Text>
        {task.artifacts.length ? <Text style={[t.meta, { color: c.foregroundMuted }]}>· 产物 {uniqueArtifacts(task).length}</Text> : null}
        {task.carriedFrom ? <Text style={[t.meta, { color: c.foregroundMuted }]}>· 上周期带入</Text> : null}
        <View style={{ flex: 1 }} />
        <Text style={[t.meta, { color: c.accent }]}>详情</Text>
        <Icon name="ChevronRight" size={12} color={c.accent} />
      </Pressable>
    </Card>
  );
}

/** Newest first, one row per file name (the console sometimes submits a name twice). */
function uniqueArtifacts(task: Task) {
  const seen = new Map<string, Task["artifacts"][number]>();
  for (const a of task.artifacts) seen.set(a.name, a);
  return [...seen.values()].reverse();
}

const MOVE_OUT_LABELS = {
  console: "单独开控制台",
  later: "以后做",
  drop: "放弃",
} as const;
const CHILD_STATUS: Record<string, string> = {
  running: "运行中",
  initializing: "启动中",
  idle: "空闲",
  closed: "已结束",
  error: "出错",
};

function TaskRow({
  theme,
  task,
  facts,
  onOpen,
}: {
  theme: Theme;
  task: Task;
  facts: ChildFact[];
  onOpen: (id: string) => void;
}) {
  const t = type(theme);
  const c = theme.colors;
  const terminal = ["done", "moved_out", "dropped"].includes(task.status);
  const running = facts.some((f) => !f.archived && LIVE.has(f.status));
  const permission = facts.some(
    (f) => !f.archived && f.attention === "permission",
  );
  const freshReports = task.reports.filter(
    (r) => r.at > task.reviewedAt && !r.text.startsWith("提交产物"),
  );
  const fresh = freshReports.length;
  // The newest word from a sub-agent, when the console has not written it up yet: what is happening now.
  const latest = !terminal ? freshReports.at(-1) : undefined;

  let detail: { text: string; warn?: boolean } | null = null;
  if (task.moveOut)
    detail = {
      text: `${MOVE_OUT_LABELS[task.moveOut.to]}：${task.moveOut.reason}`,
    };
  else if (task.blocker && !terminal)
    detail = { text: `等：${task.blocker}`, warn: true };
  else if (task.next && !terminal) detail = { text: task.next };
  else if (task.evidence.at(-1))
    detail = { text: splitSummary(task.evidence.at(-1)!.text).title };
  const stage =
    task.stage && !terminal
      ? STAGE_LABELS[task.stage]
      : task.status === "done"
        ? null
        : STATUS_LABELS[task.status];
  const signals = [
    permission ? "agent 等权限" : running ? "agent 在跑" : null,
    latest ? `${clock(latest.at)} ${splitSummary(latest.text).title}` : null,
    fresh > 1
      ? `另 ${fresh - 1} 条待控制台登记`
      : latest
        ? "待控制台登记"
        : null,
    task.carriedFrom && !terminal ? "上周期带入" : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <Row
      theme={theme}
      onPress={() => onOpen(task.id)}
      style={{ paddingHorizontal: SPACE.sm, paddingVertical: SPACE.sm }}
    >
      <View
        style={{
          flexDirection: "row",
          gap: SPACE.md,
          alignItems: "flex-start",
        }}
      >
        <View style={{ paddingTop: 2 }}>
          <StatusIcon theme={theme} status={task.status} />
        </View>
        <View style={{ flex: 1, gap: 1 }}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: SPACE.sm,
            }}
          >
            <Text
              numberOfLines={1}
              style={[
                t.label,
                {
                  flexShrink: 1,
                  color: terminal ? c.foregroundMuted : c.foreground,
                },
              ]}
            >
              {task.title}
            </Text>
            {task.priority === "P0" && !terminal ? (
              <Text
                style={[t.meta, { color: c.statusDanger, fontWeight: "600" }]}
              >
                P0
              </Text>
            ) : null}
          </View>
          {stage || detail ? (
            <Text
              numberOfLines={1}
              style={[
                t.meta,
                { color: detail?.warn ? c.statusWarning : c.foregroundMuted },
              ]}
            >
              {[stage, detail?.text].filter(Boolean).join(" · ")}
            </Text>
          ) : null}
          {signals ? (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: SPACE.xs,
              }}
            >
              {running || permission ? (
                <View
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: 3,
                    backgroundColor: permission
                      ? c.statusWarning
                      : c.statusSuccess,
                  }}
                />
              ) : null}
              <Text
                numberOfLines={2}
                style={[
                  t.meta,
                  {
                    flexShrink: 1,
                    color: permission
                      ? c.statusWarning
                      : latest
                        ? c.foreground
                        : c.foregroundMuted,
                  },
                ]}
              >
                {signals}
              </Text>
            </View>
          ) : null}
        </View>
        <View style={{ paddingTop: 3 }}>
          <Icon name="ChevronRight" size={14} color={c.foregroundMuted} />
        </View>
      </View>
    </Row>
  );
}

function Field({
  theme,
  label,
  children,
}: {
  theme: Theme;
  label: string;
  children: ReactNode;
}) {
  const t = type(theme);
  return (
    <View style={{ gap: SPACE.xxs }}>
      <Text style={[t.meta, { color: theme.colors.foregroundMuted }]}>
        {label}
      </Text>
      {typeof children === "string" ? (
        <Text style={[t.body, { color: theme.colors.foreground }]}>
          {children}
        </Text>
      ) : (
        children
      )}
    </View>
  );
}

/** Opens a file in Paseo's own file panel beside the board; false when it can't (outside the workspace). */
type OpenFile = (path: string) => boolean;

/** The task's detail in place of the side column (wide) or the whole board (narrow), never a popup. */
function TaskPanel({
  theme,
  board,
  task,
  facts,
  onClose,
  openFile,
  skipSummary,
}: {
  theme: Theme;
  board: Board;
  task: Task;
  facts: ChildFact[];
  onClose: () => void;
  openFile: OpenFile;
  skipSummary?: boolean;
}) {
  const t = type(theme);
  const c = theme.colors;
  return (
    <Card theme={theme} style={{ gap: SPACE.lg }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
        <Pressable
          accessibilityRole="button"
          onPress={onClose}
          hitSlop={8}
          style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: SPACE.xs, opacity: pressed ? 0.6 : 1 })}
        >
          <Icon name="ArrowLeft" size={14} color={c.accent} />
          <Text style={[t.meta, { color: c.accent }]}>返回</Text>
        </Pressable>
        <View style={{ flex: 1 }} />
        <Text style={[t.meta, { color: c.foregroundMuted }]}>{task.id}</Text>
      </View>
      <Text style={[t.title, { color: c.foreground }]}>{task.title}</Text>
      <TaskDetail theme={theme} board={board} task={task} facts={facts} openFile={openFile} skipSummary={skipSummary} />
    </Card>
  );
}

function TaskDetail({
  theme,
  board,
  task,
  facts,
  openFile,
  skipSummary,
}: {
  theme: Theme;
  board: Board;
  task: Task;
  facts: ChildFact[];
  openFile: OpenFile;
  skipSummary?: boolean;
}) {
  const addDraft = useDraft(board.consoleId);
  const setPriority = useRpc(taskPriorityRpc);
  const [mode, setMode] = useState<"note" | "explain" | null>(null);
  const [text, setText] = useState("");
  const [artifact, setArtifact] = useState<string | null>(null);
  const [showArtifacts, setShowArtifacts] = useState(false);
  const [showEnded, setShowEnded] = useState(false);
  const [allHistory, setAllHistory] = useState(false);
  const t = type(theme);
  const c = theme.colors;
  const terminal = TERMINAL.has(task.status);
  const notes = board.inputs.filter((i) => i.taskId === task.id && !i.decisionId);
  const history = [
    ...stepsOf(task),
    ...board.timeline
      .filter((e) => e.taskId === task.id && e.kind !== "artifact")
      .map((e) => ({ at: e.at, who: e.by === "user" ? "你" : "变更", text: e.text, fresh: false })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  const shown = allHistory ? history : history.slice(0, 8);
  const timeWidth = shown.every((h) => when(h.at).length <= 5) ? 40 : 76;
  const att = useMemo(() => deriveAttention(board), [board]);
  const asks = att.asks.filter((d) => d.taskId === task.id);
  const receipts = [...att.drafted, ...att.waiting].filter((x) => x.decision.taskId === task.id);
  const reviews = att.reviews.filter((d) => d.taskId === task.id);
  // Queued or stuck tasks: one tap asks the console to (re)start; a pending request replaces the button.
  const canGo = !terminal && task.status !== "working" && !asks.length;
  const goInput = board.inputs.filter((i) => i.taskId === task.id && i.kind === "go" && i.status !== "replied" && i.status !== "acked").at(-1);
  const goLabel = task.status === "queued" ? "开始推进" : "继续推进";
  const files = uniqueArtifacts(task);
  const liveFacts = facts.filter((f) => !f.archived && f.status !== "closed");
  const ended = facts.filter((f) => f.archived || f.status === "closed");
  const factRow = (f: ChildFact) => (
    <Text key={f.agentId} numberOfLines={1} style={[t.body, { color: c.foreground }]}>
      {f.title ?? f.role ?? f.agentId.slice(0, 8)}
      <Text style={{ color: c.foregroundMuted }}>
        {" · "}
        {[f.role, f.provider, f.archived ? "已归档" : (CHILD_STATUS[f.status] ?? f.status)].filter(Boolean).join(" · ")}
      </Text>
    </Text>
  );

  return (
    <View style={{ gap: SPACE.xl }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.md, flexWrap: "wrap" }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.xs }}>
          <StatusIcon theme={theme} status={task.status} />
          <Text style={[t.label, { color: statusColor(theme, task.status) }]}>{STATUS_LABELS[task.status]}</Text>
        </View>
        {task.status !== "moved_out" && task.status !== "dropped" ? (
          <StageChip theme={theme} stage={task.stage} done={task.status === "done"} />
        ) : null}
        <Text style={[t.meta, { color: c.foregroundMuted }]}>
          {[task.priority, task.kind ? KIND_LABELS[task.kind] : null, `更新于 ${when(task.updatedAt)}`].filter(Boolean).join(" · ")}
        </Text>
      </View>
      {asks.length || receipts.length || reviews.length ? (
        // What the task waits on from the user, answerable right here; drafts go out from the tray below.
        <View style={{ gap: SPACE.md, borderLeftWidth: 3, borderLeftColor: asks.length ? c.statusWarning : c.border, paddingLeft: SPACE.lg }}>
          {asks.length ? (
            <Text style={[t.label, { color: c.statusWarning }]}>
              {asks.length > 1 ? `待你决定 · ${asks.length} 题` : "待你决定"}
            </Text>
          ) : null}
          {asks.map((d) => (
            <DecisionBlock key={d.id} theme={theme} board={board} decision={d} />
          ))}
          {receipts.length ? (
            <View style={{ gap: SPACE.xxs }}>
              {receipts.map(({ decision, input }) => (
                <ReceiptRow key={decision.id} theme={theme} board={board} decision={decision} input={input} />
              ))}
            </View>
          ) : null}
          {reviews.length ? (
            <View style={{ gap: SPACE.sm }}>
              <Text style={[t.meta, { color: c.foregroundMuted }]}>控制台已决定，可复核 · {reviews.length}</Text>
              {reviews.map((d, i) => (
                <ReviewRow key={d.id} theme={theme} board={board} decision={d} first={i === 0} />
              ))}
            </View>
          ) : null}
        </View>
      ) : null}
      {canGo ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.md, flexWrap: "wrap", borderLeftWidth: 3, borderLeftColor: c.accent, paddingLeft: SPACE.lg }}>
          {goInput ? (
            <Text style={[t.body, { color: c.foregroundMuted }]}>
              已请控制台{goLabel}（{goInput.status === "draft" ? "待发送，在下方发送" : "已提交，等控制台处理"}）
            </Text>
          ) : (
            <>
              <Button
                theme={theme}
                primary
                icon="Play"
                label={goLabel}
                onPress={() =>
                  void addDraft({
                    kind: "go",
                    taskId: task.id,
                    text:
                      task.status === "queued"
                        ? "开始推进这个任务，按你提的流程做。"
                        : "可以继续了，接着推进这个任务。",
                  })
                }
              />
              <Text style={[t.meta, { flex: 1, color: c.foregroundMuted }]}>
                {task.status === "queued" ? "排队中，确认后控制台开始派人做；有额外要求可以再写批注。" : `现在${STATUS_LABELS[task.status]}，阻碍解除后点这里让控制台接着做。`}
              </Text>
            </>
          )}
        </View>
      ) : null}
      {skipSummary ? null : <TaskSummary theme={theme} task={task} fold={false} />}
      {task.blocker && !terminal ? (
        <Field theme={theme} label="在等">
          <Text style={[t.body, { color: c.foreground }]}>{task.blocker}</Text>
        </Field>
      ) : null}
      {task.next && !terminal && !task.summary ? (
        <Field theme={theme} label="下一步">
          <Text style={[t.body, { color: c.foreground }]}>{task.next}</Text>
        </Field>
      ) : null}
      {task.moveOut ? (
        <Field theme={theme} label={`移出（${MOVE_OUT_LABELS[task.moveOut.to]}）`}>
          {task.moveOut.reason}
        </Field>
      ) : null}
      {history.length ? (
        <Field theme={theme} label="推进记录">
          <View style={{ gap: SPACE.sm }}>
            {shown.map((h, i) => (
              <View key={i} style={{ flexDirection: "row", gap: SPACE.md }}>
                <Text style={[t.meta, { color: c.foregroundMuted, width: timeWidth, paddingTop: 1 }]}>{when(h.at)}</Text>
                <View style={{ flex: 1 }}>
                  <Brief theme={theme} text={h.text} prefix={h.who} titleStyle={t.body} />
                </View>
              </View>
            ))}
            {history.length > 8 ? (
              <Text accessibilityRole="button" onPress={() => setAllHistory((v) => !v)} style={[t.meta, { color: c.accent }]}>
                {allHistory ? "收起" : `全部 ${history.length} 条`}
              </Text>
            ) : null}
          </View>
        </Field>
      ) : null}
      {notes.length ? (
        <Field theme={theme} label="批注与解释">
          <View style={{ gap: SPACE.sm }}>
            {notes.map((n) => (
              <View key={n.id}>
                <Text style={[t.body, { color: c.foreground }]}>
                  <Text style={{ color: c.foregroundMuted }}>你（{INPUT_KIND_LABELS[n.kind]}）：</Text>
                  {n.text}
                </Text>
                {n.reply ? (
                  <View style={{ marginLeft: SPACE.lg }}>
                    <Brief theme={theme} text={n.reply} prefix="控制台：" titleStyle={t.body} />
                  </View>
                ) : null}
              </View>
            ))}
          </View>
        </Field>
      ) : null}
      {mode ? (
        <InlineComposer
          theme={theme}
          value={text}
          onChange={setText}
          placeholder={mode === "note" ? "批注会和其他待发内容一起发给控制台" : "想让控制台解释什么？"}
          onSubmit={() =>
            void addDraft({
              kind: mode,
              taskId: task.id,
              text: text || (mode === "explain" ? "请解释这个任务的现状、做法和风险" : ""),
            }).then((ok) => {
              if (!ok) return;
              setText("");
              setMode(null);
            })
          }
          allowEmpty={mode === "explain"}
        />
      ) : (
        <View style={{ flexDirection: "row", gap: SPACE.sm, alignItems: "center", flexWrap: "wrap" }}>
          <Button theme={theme} icon="StickyNote" label="写批注" onPress={() => setMode("note")} />
          <Button theme={theme} icon="MessageCircleQuestion" label="请控制台解释" onPress={() => setMode("explain")} />
          {terminal ? null : (
            <View style={{ flexDirection: "row", gap: SPACE.sm, alignItems: "center", marginLeft: SPACE.md }}>
              <Text style={[t.meta, { color: c.foregroundMuted }]}>优先级</Text>
              {PRIORITIES.map((p) => (
                <Chip
                  key={p}
                  theme={theme}
                  label={p}
                  filled={p === task.priority}
                  color={p === task.priority ? c.accent : undefined}
                  onPress={
                    p === task.priority
                      ? undefined
                      : () => void setPriority({ consoleId: board.consoleId, taskId: task.id, priority: p })
                  }
                />
              ))}
            </View>
          )}
        </View>
      )}
      {facts.length ? (
        <Field theme={theme} label={`子 agent${liveFacts.length ? ` · ${liveFacts.length} 个开着` : ""}`}>
          <View style={{ gap: SPACE.xxs }}>
            {liveFacts.map(factRow)}
            {ended.length ? (
              <>
                <Disclosure
                  theme={theme}
                  icon="Archive"
                  text={`已结束 ${ended.length} 个`}
                  open={showEnded}
                  onPress={() => setShowEnded((v) => !v)}
                />
                {showEnded ? ended.map(factRow) : null}
              </>
            ) : null}
          </View>
        </Field>
      ) : null}
      {files.length ? (
        <View style={{ gap: SPACE.xs }}>
          <Disclosure
            theme={theme}
            icon="FileText"
            text={`产物 ${files.length} 个`}
            open={showArtifacts}
            onPress={() => setShowArtifacts((v) => !v)}
          />
          {showArtifacts
            ? files.map((a) => (
                <View key={a.path} style={{ gap: SPACE.xs }}>
                  <Row
                    theme={theme}
                    onPress={() => (openFile(a.path) ? setArtifact(null) : setArtifact(artifact === a.path ? null : a.path))}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
                      <Icon name="FileText" size={14} color={c.foregroundMuted} />
                      <Text numberOfLines={1} style={[t.body, { flex: 1, color: c.foreground }]}>
                        {a.name}
                      </Text>
                    </View>
                  </Row>
                  {artifact === a.path ? <ArtifactPreview theme={theme} consoleId={board.consoleId} path={a.path} /> : null}
                </View>
              ))
            : null}
        </View>
      ) : null}
    </View>
  );
}

// ---- Secondary info: one tab at a time on narrow screens ----

type InfoTab = "activity" | "goal" | "replies" | "past";

function InfoTabs({
  theme,
  board,
  initial,
}: {
  theme: Theme;
  board: Board;
  initial: number;
}) {
  const [tab, setTab] = useState<InfoTab>("activity");
  const batch = board.batch!;
  const replies = substantiveReplies(board);
  const tabs: { key: InfoTab; label: string; count?: string }[] = [
    { key: "activity", label: "动态" },
    {
      key: "goal",
      label: batch.mode === "stream" ? "方向" : "目标",
      count: criteriaCount(board)?.replace("验收 ", ""),
    },
  ];
  if (replies.length)
    tabs.push({ key: "replies", label: "回复", count: String(replies.length) });
  if (board.pastBatches.length)
    tabs.push({
      key: "past",
      label: "以往",
      count: String(board.pastBatches.length),
    });
  return (
    <Card theme={theme}>
      <Tabs theme={theme} tabs={tabs} value={tab} onChange={setTab} />
      {tab === "activity" ? (
        <Activity
          theme={theme}
          timeline={activityOf(board)}
          initial={initial}
        />
      ) : null}
      {tab === "goal" ? (
        <View style={{ gap: SPACE.xl }}>
          <GoalView theme={theme} board={board} batch={batch} />
          {batch.milestones.length ? (
            <MilestoneList
              theme={theme}
              board={board}
              milestones={batch.milestones}
            />
          ) : null}
        </View>
      ) : null}
      {tab === "replies" ? <Replies theme={theme} replies={replies} /> : null}
      {tab === "past" ? <PastBatchList theme={theme} board={board} /> : null}
    </Card>
  );
}

/** Answers to notes and explain requests. Receipts for answered decisions live with the decision. */
const substantiveReplies = (board: Board) =>
  board.inputs
    .filter(
      (i) =>
        i.status === "replied" && (i.kind === "note" || i.kind === "explain"),
    )
    .reverse();

function Replies({ theme, replies }: { theme: Theme; replies: UserInput[] }) {
  const t = type(theme);
  const c = theme.colors;
  return (
    <View style={{ gap: SPACE.lg }}>
      {replies.map((input) => (
        <View key={input.id} style={{ gap: SPACE.xxs }}>
          <Text
            numberOfLines={1}
            style={[t.meta, { color: c.foregroundMuted }]}
          >
            你{INPUT_KIND_LABELS[input.kind]}
            {input.taskId ? ` ${input.taskId}` : ""}：{input.text}
          </Text>
          <Brief theme={theme} text={input.reply ?? ""} titleStyle={t.body} />
        </View>
      ))}
    </View>
  );
}

function ArtifactPreview({
  theme,
  consoleId,
  path,
}: {
  theme: Theme;
  consoleId: string;
  path: string;
}) {
  const read = useRpc(artifactReadRpc);
  const query = useQuery({
    queryKey: ["paseo-console", "artifact", consoleId, path],
    queryFn: () => read({ consoleId, path }),
  });
  const t = type(theme);
  if (query.isLoading)
    return (
      <Text style={[t.meta, { color: theme.colors.foregroundMuted }]}>
        读取中…
      </Text>
    );
  if (query.error)
    return (
      <Text style={[t.meta, { color: theme.colors.statusDanger }]}>
        {String(query.error)}
      </Text>
    );
  const body = query.data!;
  const markdown = /\.(md|markdown)$/i.test(path)
    ? body.text
    : `\`\`\`\n${body.text}\n\`\`\``;
  return (
    <View
      style={{
        marginTop: SPACE.xs,
        padding: SPACE.lg,
        borderRadius: RADIUS.md,
        backgroundColor: theme.colors.surface0,
      }}
    >
      <Text
        selectable
        style={[
          t.meta,
          { color: theme.colors.foregroundMuted, marginBottom: SPACE.sm },
        ]}
      >
        {path}
      </Text>
      <Markdown>
        {markdown + (body.truncated ? "\n\n…（只显示前 256 KB）" : "")}
      </Markdown>
    </View>
  );
}

function InlineComposer({
  theme,
  value,
  onChange,
  placeholder,
  onSubmit,
  allowEmpty,
}: {
  theme: Theme;
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  onSubmit: () => void;
  allowEmpty?: boolean;
}) {
  return (
    <View
      style={{ flexDirection: "row", gap: SPACE.sm, alignItems: "flex-end" }}
    >
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        multiline
        style={{
          flex: 1,
          minHeight: 34,
          maxHeight: 120,
          borderRadius: RADIUS.md,
          paddingHorizontal: SPACE.md + 2,
          paddingVertical: SPACE.sm,
          color: theme.colors.foreground,
          backgroundColor: theme.colors.surface0,
          borderWidth: 1,
          borderColor: theme.colors.border,
          ...type(theme).body,
        }}
      />
      <Button
        theme={theme}
        label="加入待发"
        primary
        disabled={!allowEmpty && !value.trim()}
        onPress={onSubmit}
      />
    </View>
  );
}

function DraftTray({
  theme,
  board,
  drafts,
  pad,
}: {
  theme: Theme;
  board: Board;
  drafts: UserInput[];
  pad: number;
}) {
  const send = useRpc(inputSendRpc);
  const discard = useRpc(inputDiscardRpc);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const t = type(theme);
  const c = theme.colors;
  const showList = drafts.length <= 2 || expanded;
  const counts = new Map<string, number>();
  for (const d of drafts)
    counts.set(
      INPUT_KIND_LABELS[d.kind],
      (counts.get(INPUT_KIND_LABELS[d.kind]) ?? 0) + 1,
    );
  const summary = [...counts].map(([k, n]) => `${k} ${n}`).join(" · ");
  return (
    <View
      style={[
        {
          backgroundColor: c.surface1,
          paddingHorizontal: pad,
          paddingVertical: SPACE.md,
          gap: SPACE.xs,
        },
        raised(c),
      ]}
    >
      {showList ? (
        <ScrollView style={{ maxHeight: 180 }}>
          {drafts.map((d) => (
            <View
              key={d.id}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: SPACE.sm,
                minHeight: 28,
              }}
            >
              <Icon
                name="CornerDownRight"
                size={12}
                color={c.foregroundMuted}
              />
              <Text
                numberOfLines={1}
                style={[t.meta, { flex: 1, color: c.foreground }]}
              >
                <Text style={{ color: c.foregroundMuted }}>
                  {INPUT_KIND_LABELS[d.kind]}
                  {d.decisionId || d.taskId
                    ? ` ${[d.decisionId, d.taskId].filter(Boolean).join("/")}`
                    : ""}
                  ：
                </Text>
                {d.text}
              </Text>
              <Text
                accessibilityRole="button"
                accessibilityLabel={`撤回 ${d.id}`}
                onPress={() =>
                  void discard({ consoleId: board.consoleId, id: d.id })
                }
                style={[
                  t.meta,
                  {
                    color: c.foregroundMuted,
                    paddingHorizontal: SPACE.xs,
                    paddingVertical: SPACE.xs,
                  },
                ]}
              >
                {d.kind === "priority" ? "撤回通知" : "撤回"}
              </Text>
            </View>
          ))}
        </ScrollView>
      ) : null}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: SPACE.sm,
          flexWrap: "wrap",
        }}
      >
        <Text
          style={[t.meta, { flex: 1, minWidth: 160, color: c.foregroundMuted }]}
        >
          待发 {summary}
          {drafts.length > 2 ? (
            <Text
              accessibilityRole="button"
              onPress={() => setExpanded((v) => !v)}
              style={{ color: c.accent }}
            >
              {expanded ? "  收起" : "  查看明细"}
            </Text>
          ) : null}
          {"  ·  控制台这一轮结束后送达"}
        </Text>
        <Button
          theme={theme}
          primary
          icon="Send"
          disabled={busy}
          label={`发送全部 ${drafts.length} 条`}
          onPress={async () => {
            setBusy(true);
            try {
              const result = await send({ consoleId: board.consoleId });
              toast.show(`已排队发送 ${result.sent} 条`, {
                variant: "success",
              });
            } catch (error) {
              toast.show(
                error instanceof Error ? error.message : String(error),
                { variant: "error" },
              );
            } finally {
              setBusy(false);
            }
          }}
        />
      </View>
    </View>
  );
}
