import { type Board, type ChildFact, isTerminal } from "./model";

export type DriftKind =
  | "unassigned_child"
  | "unregistered_report"
  | "working_without_agent"
  | "terminal_with_live_agent"
  | "input_unanswered"
  | "milestone_ready"
  | "waiting_user_without_question"
  | "dispatch_before_go";

export interface Drift {
  kind: DriftKind;
  taskId?: string;
  agentId?: string;
  inputId?: string;
  text: string;
}

const LIVE = new Set(["running", "initializing"]);

/** warn: the user should know (they are being waited on, or work started before their answer). */
export function driftSeverity(kind: DriftKind): "warn" | "info" {
  return kind === "dispatch_before_go" || kind === "waiting_user_without_question" || kind === "input_unanswered" ? "warn" : "info";
}

const GRACE_MS = 5 * 60_000;

/**
 * Differences between what the console declared on the board and what Paseo shows. The board
 * surfaces them instead of guessing a conclusion.
 */
export function computeDrift(board: Board, children: readonly ChildFact[], options: { grace?: boolean } = {}): Drift[] {
  const drift: Drift[] = [];
  // The UI waits a few minutes before showing bookkeeping lag; the console and the finish gate see it at once.
  const settled = (iso: string) => !options.grace || Date.now() - Date.parse(iso) > GRACE_MS;
  const taskIds = new Set(board.tasks.map((task) => task.id));
  const name = (child: ChildFact) => child.title ?? child.agentId.slice(0, 8);

  for (const child of children) {
    if (child.archived) continue;
    if (!child.taskId || !taskIds.has(child.taskId)) {
      drift.push({
        kind: "unassigned_child",
        agentId: child.agentId,
        text: child.taskId
          ? `子 agent「${name(child)}」的任务 label ${child.taskId} 不在看板上`
          : `子 agent「${name(child)}」没有任务 label，看板不知道它属于哪个任务`,
      });
    }
  }

  if (board.batch?.status === "planning") {
    const gated = new Set(
      board.decisions.filter((d) => d.status === "open" && d.mode === "ask" && d.phase === "kickoff").map((d) => d.taskId ?? "*"),
    );
    for (const child of children) {
      const affected = gated.has("*") || (child.taskId !== null && gated.has(child.taskId));
      if (!child.archived && affected && (child.role === "implementer" || child.role === "deployer")) {
        drift.push({
          kind: "dispatch_before_go",
          agentId: child.agentId,
          text: `${child.taskId ?? "某任务"} 的开局问题还没答复，已经派了${child.role === "implementer" ? "实施" : "发布"}子 agent「${name(child)}」`,
        });
      }
    }
  }

  for (const task of board.tasks) {
    const mine = children.filter((child) => child.taskId === task.id);
    if (!isTerminal(task.status)) {
      for (const child of mine) {
        if (!child.archived && !LIVE.has(child.status) && child.updatedAt > task.reviewedAt && settled(child.updatedAt)) {
          drift.push({
            kind: "unregistered_report",
            taskId: task.id,
            agentId: child.agentId,
            text: `${task.id} 的子 agent「${name(child)}」已停下，回报还没登记到看板`,
          });
        }
      }
      const freshReports = task.reports.filter((report) => report.at > task.reviewedAt && settled(report.at)).length;
      if (freshReports > 0) {
        drift.push({ kind: "unregistered_report", taskId: task.id, text: `${task.id} 有 ${freshReports} 条子 agent 上报未处理` });
      }
      if (
        task.status === "waiting_user" &&
        !board.decisions.some((d) => d.status === "open" && d.taskId === task.id) &&
        !board.inputs.some((i) => i.taskId === task.id && (i.status === "sent" || i.status === "draft"))
      ) {
        drift.push({
          kind: "waiting_user_without_question",
          taskId: task.id,
          text: `${task.id} 标为等你，但没有待你决定的问题；要么开 decision，要么推进状态`,
        });
      }
      if (task.status === "working" && settled(task.updatedAt) && !mine.some((child) => LIVE.has(child.status) && !child.archived)) {
        drift.push({ kind: "working_without_agent", taskId: task.id, text: `${task.id} 标为进行中，但没有在跑的子 agent` });
      }
    } else {
      const live = mine.filter((child) => !child.archived);
      if (live.length > 0 && task.status !== "moved_out" && settled(task.updatedAt)) {
        drift.push({
          kind: "terminal_with_live_agent",
          taskId: task.id,
          text: `${task.id} 已结束，还有 ${live.length} 个子 agent 未归档`,
        });
      }
    }
  }

  for (const milestone of board.batch?.milestones ?? []) {
    if (milestone.status !== "pending" || !milestone.taskIds.length) continue;
    const linked = board.tasks.filter((task) => milestone.taskIds.includes(task.id));
    if (linked.length && linked.every((task) => isTerminal(task.status)) && linked.every((task) => settled(task.updatedAt))) {
      drift.push({
        kind: "milestone_ready",
        text: `里程碑 ${milestone.id}「${milestone.title}」的关联任务都已结束，还没标记达成或未达成`,
      });
    }
  }

  for (const input of board.inputs) {
    // A sent message waits for the console's current turn to end; only flag it when it lingers.
    if (input.status === "sent" && Date.now() - Date.parse(input.sentAt ?? input.createdAt) > 10 * 60_000) {
      drift.push({
        kind: "input_unanswered",
        inputId: input.id,
        taskId: input.taskId,
        text: `${input.id} 送达控制台超过 10 分钟，还没确认或回复`,
      });
    }
  }
  return drift;
}
