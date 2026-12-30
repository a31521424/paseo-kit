import { z } from "zod";

// Agent metadata key that marks an agent as a console. Labels can't be written from a plugin, so
// the marker lives in metadata, which `agent.open.before` reads.
export const CONSOLE_METADATA_KEY = "paseo-console";
// Label the console puts on sub-agents it dispatches for a task (create_agent labels).
export const TASK_LABEL = "paseo-console.task";
export const ROLE_LABEL = "paseo-console.role";
export const PARENT_LABEL = "paseo.parent-agent-id";

export const consoleMarkerSchema = z.object({
  role: z.enum(["console", "former"]),
  since: z.string(),
  scope: z.string().optional(),
});
export type ConsoleMarker = z.infer<typeof consoleMarkerSchema>;

export function readMarker(metadata: Readonly<Record<string, unknown>> | null | undefined): ConsoleMarker | null {
  const parsed = consoleMarkerSchema.safeParse(metadata?.[CONSOLE_METADATA_KEY]);
  return parsed.success ? parsed.data : null;
}

export const PRIORITIES = ["P0", "P1", "P2"] as const;
export const STAGES = ["investigate", "plan", "review", "implement", "verify", "release"] as const;
export const STAGE_LABELS: Record<(typeof STAGES)[number], string> = {
  investigate: "调查",
  plan: "方案",
  review: "评审",
  implement: "实施",
  verify: "验证",
  release: "发布",
};
export const TASK_STATUSES = [
  "queued",
  "working",
  "waiting_user",
  "waiting_external",
  "blocked",
  "done",
  "moved_out",
  "dropped",
] as const;
export const TERMINAL_STATUSES: readonly TaskStatus[] = ["done", "moved_out", "dropped"];
export const STATUS_LABELS: Record<(typeof TASK_STATUSES)[number], string> = {
  queued: "排队",
  working: "进行中",
  waiting_user: "等你",
  waiting_external: "等外部",
  blocked: "阻塞",
  done: "完成",
  moved_out: "移出",
  dropped: "放弃",
};
export const KINDS = ["evaluate", "investigate", "implement", "release"] as const;
export const KIND_LABELS: Record<(typeof KINDS)[number], string> = {
  evaluate: "只评估",
  investigate: "仅排查",
  implement: "实施",
  release: "可发布",
};
export const MOVE_OUT_TARGETS = ["console", "later", "drop"] as const;

export type Priority = (typeof PRIORITIES)[number];
export type Stage = (typeof STAGES)[number];
export type TaskStatus = (typeof TASK_STATUSES)[number];
export type TaskKind = (typeof KINDS)[number];

const entrySchema = z.object({ at: z.string(), by: z.string(), text: z.string(), link: z.string().optional() });
export type Entry = z.infer<typeof entrySchema>;

const artifactSchema = z.object({
  name: z.string(),
  path: z.string(),
  at: z.string(),
  by: z.string(),
  bytes: z.number().optional(),
});
export type Artifact = z.infer<typeof artifactSchema>;

export const taskSchema = z.object({
  id: z.string(),
  title: z.string(),
  priority: z.enum(PRIORITIES),
  order: z.number(),
  kind: z.enum(KINDS).optional(),
  stage: z.enum(STAGES).optional(),
  status: z.enum(TASK_STATUSES),
  next: z.string().optional(),
  blocker: z.string().optional(),
  // The console's own rundown of where the task stands (Markdown), rewritten as it moves.
  summary: z.string().optional(),
  summaryAt: z.string().optional(),
  refs: z.array(z.string()).default([]),
  addedAfterStart: z.boolean().default(false),
  // Stream mode: the period this unfinished task was carried over from.
  carriedFrom: z.string().optional(),
  moveOut: z.object({ to: z.enum(MOVE_OUT_TARGETS), reason: z.string() }).optional(),
  evidence: z.array(entrySchema).default([]),
  reports: z.array(entrySchema).default([]),
  artifacts: z.array(artifactSchema).default([]),
  createdAt: z.string(),
  updatedAt: z.string(),
  // When the console last looked at this task's sub-agent reports (any write by the console).
  reviewedAt: z.string(),
});
export type Task = z.infer<typeof taskSchema>;

export const decisionSchema = z.object({
  id: z.string(),
  taskId: z.string().optional(),
  question: z.string(),
  options: z.array(z.object({ key: z.string(), label: z.string(), consequence: z.string().optional() })),
  recommend: z.string(),
  blocking: z.boolean().default(false),
  // ask: the console waits for the user. review: the console already chose and kept going; the
  // user confirms or corrects it afterwards.
  mode: z.enum(["ask", "review"]).default("ask"),
  // kickoff: raised while the batch is still planning, before dispatch.
  phase: z.enum(["kickoff", "run"]).default("run"),
  chosen: z.string().optional(),
  reason: z.string().optional(),
  impact: z.string().optional(),
  status: z.enum(["open", "closed"]),
  verdict: z.enum(["answered", "confirmed", "corrected", "assumed"]).optional(),
  answer: z.string().optional(),
  note: z.string().optional(),
  createdAt: z.string(),
  closedAt: z.string().optional(),
});
export type Decision = z.infer<typeof decisionSchema>;

export const INPUT_KINDS = ["note", "explain", "answer", "priority", "correct", "go"] as const;
export const INPUT_KIND_LABELS: Record<(typeof INPUT_KINDS)[number], string> = {
  note: "批注",
  explain: "请解释",
  answer: "答复",
  priority: "调优先级",
  correct: "更正",
  go: "推进",
};
export const inputSchema = z.object({
  id: z.string(),
  kind: z.enum(INPUT_KINDS),
  taskId: z.string().optional(),
  decisionId: z.string().optional(),
  text: z.string(),
  status: z.enum(["draft", "sent", "acked", "replied"]),
  reply: z.string().optional(),
  createdAt: z.string(),
  sentAt: z.string().optional(),
  doneAt: z.string().optional(),
});
export type UserInput = z.infer<typeof inputSchema>;

export const criterionSchema = z.object({
  id: z.string(),
  text: z.string(),
  met: z.boolean().default(false),
  evidence: z.string().optional(),
  metAt: z.string().optional(),
});
export type Criterion = z.infer<typeof criterionSchema>;

export const MILESTONE_STATUSES = ["pending", "reached", "missed", "dropped"] as const;
export const MILESTONE_STATUS_LABELS: Record<(typeof MILESTONE_STATUSES)[number], string> = {
  pending: "未到",
  reached: "达成",
  missed: "未达成",
  dropped: "取消",
};
export const milestoneSchema = z.object({
  id: z.string(),
  title: z.string(),
  taskIds: z.array(z.string()).default([]),
  target: z.string().optional(),
  status: z.enum(MILESTONE_STATUSES),
  note: z.string().optional(),
  reachedAt: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Milestone = z.infer<typeof milestoneSchema>;

// Timeline of the batch: written automatically on key state changes, plus `event.log` by the console.
export const EVENT_KINDS = [
  "batch",
  "task",
  "status",
  "stage",
  "priority",
  "decision",
  "milestone",
  "criterion",
  "input",
  "artifact",
  "note",
  "risk",
  "incident",
  "release",
  // Sub-agent progress reports, merged into the activity view by the client; never stored in the timeline.
  "report",
] as const;
export const LOGGABLE_KINDS = ["note", "risk", "incident", "release", "decision", "milestone"] as const;
export const EVENT_KIND_LABELS: Record<(typeof EVENT_KINDS)[number], string> = {
  batch: "批次",
  task: "任务",
  status: "状态",
  stage: "阶段",
  priority: "优先级",
  decision: "决定",
  milestone: "里程碑",
  criterion: "目标",
  input: "你",
  artifact: "产物",
  note: "记事",
  risk: "风险",
  incident: "事故",
  release: "发布",
  report: "子 agent",
};
export const timelineEntrySchema = z.object({
  at: z.string(),
  by: z.string(),
  kind: z.enum(EVENT_KINDS),
  text: z.string(),
  taskId: z.string().optional(),
  important: z.boolean().default(false),
});
export type TimelineEntry = z.infer<typeof timelineEntrySchema>;

// batch: a bounded, prioritized batch that is finished explicitly.
// stream: a rolling flow of small requests; the plugin closes a period every week and carries
// unfinished work into the next one.
export const BATCH_MODES = ["batch", "stream"] as const;
export type BatchMode = (typeof BATCH_MODES)[number];

export const batchSchema = z.object({
  id: z.string(),
  mode: z.enum(BATCH_MODES).default("batch"),
  title: z.string(),
  scope: z.string(),
  goal: z.string().optional(),
  criteria: z.array(criterionSchema).default([]),
  milestones: z.array(milestoneSchema).default([]),
  // planning: aligning scope and kickoff decisions, only read-only investigation. active: dispatching.
  status: z.enum(["planning", "active", "finished"]),
  goAt: z.string().optional(),
  startedAt: z.string(),
  finishedAt: z.string().optional(),
  outcome: z.string().optional(),
  finishNotes: z.string().optional(),
});
export type Batch = z.infer<typeof batchSchema>;

export const boardSchema = z.object({
  consoleId: z.string(),
  revision: z.number(),
  updatedAt: z.string(),
  project: z.string(),
  // Long-term goal of this console, kept across batches.
  mission: z.string().optional(),
  batch: batchSchema.nullable(),
  pastBatches: z.array(batchSchema.extend({ done: z.number(), total: z.number() })).default([]),
  tasks: z.array(taskSchema),
  decisions: z.array(decisionSchema),
  inputs: z.array(inputSchema),
  timeline: z.array(timelineEntrySchema).default([]),
  artifactDir: z.string().nullable(),
  // The console ended its last turn asking the user something in chat with no open ask on the
  // board. Written by the plugin from the turn's final reply, cleared when the next turn starts.
  chatAsk: z.object({ at: z.string(), text: z.string() }).nullable().optional(),
  counters: z.object({
    task: z.number(),
    decision: z.number(),
    input: z.number(),
    batch: z.number(),
    milestone: z.number().default(0),
    criterion: z.number().default(0),
    review: z.number().default(0),
  }),
});
export type Board = z.infer<typeof boardSchema>;

// Full snapshot of a finished batch, written when the next batch starts.
export const archivedBatchSchema = z.object({
  batch: batchSchema,
  tasks: z.array(taskSchema),
  decisions: z.array(decisionSchema),
  inputs: z.array(inputSchema),
  timeline: z.array(timelineEntrySchema),
});
export type ArchivedBatch = z.infer<typeof archivedBatchSchema>;

// Live facts the plugin derives from Paseo; never stored.
export const childFactSchema = z.object({
  agentId: z.string(),
  title: z.string().nullable(),
  provider: z.string(),
  role: z.string().nullable(),
  taskId: z.string().nullable(),
  status: z.string(),
  attention: z.string().nullable(),
  archived: z.boolean(),
  workspaceId: z.string().nullable(),
  updatedAt: z.string(),
});
export type ChildFact = z.infer<typeof childFactSchema>;

/** Local Monday 00:00 of the week containing `iso`. Stream periods roll over at this boundary. */
export function weekStart(iso: string): number {
  const date = new Date(iso);
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
  return date.getTime();
}

const monthDay = (time: number) => {
  const date = new Date(time);
  return `${date.getMonth() + 1}/${date.getDate()}`;
};

/** "12/21–12/27" for a closed stream period, "12/21 起" for the open one. */
export function periodLabel(batch: Pick<Batch, "startedAt" | "finishedAt">): string {
  const start = monthDay(Date.parse(batch.startedAt));
  if (!batch.finishedAt) return `${start} 起`;
  const end = monthDay(Math.max(Date.parse(batch.startedAt), Date.parse(batch.finishedAt) - 1));
  return end === start ? start : `${start}–${end}`;
}

/**
 * The board's timeline plus sub-agent reports. Reports the console has not reviewed yet are key
 * events: they are the newest news and the console has not written them up.
 */
export function activityOf(board: Board): TimelineEntry[] {
  const reports: TimelineEntry[] = board.tasks.flatMap((task) =>
    task.reports
      .filter((r) => !r.text.startsWith("提交产物"))
      .map((r) => ({ at: r.at, by: r.by, kind: "report" as const, text: `${task.id} ${r.text}`, taskId: task.id, important: r.at > task.reviewedAt })),
  );
  return [...board.timeline, ...reports].sort((a, b) => a.at.localeCompare(b.at));
}

export function isTerminal(status: TaskStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}

export function sortTasks(tasks: readonly Task[]): Task[] {
  return [...tasks].sort((a, b) => a.priority.localeCompare(b.priority) || a.order - b.order || a.id.localeCompare(b.id));
}
