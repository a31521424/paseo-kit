import { appendFile, mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve, sep } from "node:path";
import { z } from "zod";
import { computeDrift } from "../shared/drift";
import {
  type ArchivedBatch,
  archivedBatchSchema,
  type Batch,
  BATCH_MODES,
  type Board,
  boardSchema,
  type ChildFact,
  type Decision,
  INPUT_KIND_LABELS,
  INPUT_KINDS,
  isTerminal,
  KINDS,
  LOGGABLE_KINDS,
  MILESTONE_STATUS_LABELS,
  MILESTONE_STATUSES,
  type Milestone,
  MOVE_OUT_TARGETS,
  PRIORITIES,
  STAGE_LABELS,
  STAGES,
  STATUS_LABELS,
  type Task,
  TASK_STATUSES,
  type TimelineEntry,
  type UserInput,
  weekStart,
} from "../shared/model";

const STATE_ROOT = join(homedir(), ".local", "state", "paseo-console");
const ARTIFACT_ROOT = join(homedir(), ".local", "share", "paseo-console");
const SAFE_ID = /^[A-Za-z0-9_-]+$/;

const now = () => new Date().toISOString();
/** A question's first sentence, short enough to sit inside a timeline title. */
const brief = (question: string) => {
  const end = question.search(/[？?]/);
  const head = end > 0 && end < 40 ? question.slice(0, end + 1) : question;
  return head.length > 24 ? `${head.slice(0, 23)}…` : head;
};
const pad = (value: number) => String(value).padStart(2, "0");

// ---- Console operations (console_mutate). Wide input shape, strict per-op validation. ----

const text = z.string().trim().min(1);
const milestoneInput = z.object({ title: text, target: z.string().optional(), taskIds: z.array(z.string()).optional() });
const opSchemas = {
  "batch.start": z.object({
    title: text,
    scope: text,
    goal: z.string().optional(),
    mission: z.string().optional(),
    criteria: z.array(text).optional(),
    milestones: z.array(milestoneInput).optional(),
    go: z.boolean().optional(),
    mode: z.enum(BATCH_MODES).optional(),
  }),
  "batch.go": z.object({ assumeOpen: z.boolean().optional(), note: z.string().optional() }),
  "review.add": z.object({
    taskId: z.string().optional(),
    question: text,
    chosen: text,
    reason: text,
    impact: z.string().optional(),
    options: z.array(z.object({ key: text, label: text, consequence: z.string().optional() })).optional(),
  }),
  // Title and scope are required on the board, so unlike other fields "" cannot clear them.
  "batch.update": z.object({
    title: text.optional(),
    scope: text.optional(),
    goal: z.string().optional(),
    mission: z.string().optional(),
    mode: z.enum(BATCH_MODES).optional(),
  }),
  "batch.roll": z.object({ outcome: z.string().optional() }),
  "batch.finish": z.object({ outcome: text, acknowledgeWarnings: z.string().optional() }),
  "task.upsert": z.object({
    title: text.optional(),
    priority: z.enum(PRIORITIES).optional(),
    order: z.number().optional(),
    kind: z.enum(KINDS).optional(),
    stage: z.enum(STAGES).optional(),
    status: z.enum(TASK_STATUSES).optional(),
    next: z.string().optional(),
    blocker: z.string().optional(),
    summary: z.string().max(4000).optional(),
    refs: z.array(z.string()).optional(),
  }),
  "task.evidence": z.object({ text, link: z.string().optional() }),
  "task.move_out": z.object({ to: z.enum(MOVE_OUT_TARGETS), reason: text }),
  "task.reviewed": z.object({}),
  "decision.open": z.object({
    taskId: z.string().optional(),
    question: text,
    options: z.array(z.object({ key: text, label: text, consequence: z.string().optional() })).min(1),
    recommend: text,
    blocking: z.boolean().optional(),
  }),
  "decision.close": z.object({ answer: text, note: z.string().optional() }),
  "input.ack": z.object({}),
  "input.reply": z.object({ text }),
  "artifact.add": z.object({ name: text, path: text }),
  "criterion.upsert": z.object({ text: z.string().optional(), met: z.boolean().optional(), evidence: z.string().optional() }),
  "milestone.upsert": z.object({
    title: text.optional(),
    target: z.string().optional(),
    taskIds: z.array(z.string()).optional(),
    status: z.enum(MILESTONE_STATUSES).optional(),
    note: z.string().optional(),
  }),
  "event.log": z.object({ text, kind: z.enum(LOGGABLE_KINDS).optional(), taskId: z.string().optional() }),
} as const;
export type OpName = keyof typeof opSchemas;
export const OP_NAMES = Object.keys(opSchemas) as OpName[];
const NEEDS_ID: ReadonlySet<OpName> = new Set([
  "task.evidence",
  "task.move_out",
  "task.reviewed",
  "decision.close",
  "input.ack",
  "input.reply",
  "artifact.add",
]);

export interface RawOp {
  op: string;
  id?: string;
  data?: Record<string, unknown>;
}

export interface MutateResult {
  ok: boolean;
  board: Board | null;
  errors: string[];
  warnings: string[];
  created: string[];
}

const TIMELINE_CAP = 2000;

type Listener = (consoleId: string) => void;

export interface Store {
  read(consoleId: string): Promise<Board | null>;
  ensure(consoleId: string, cwd: string): Promise<Board>;
  mutate(consoleId: string, by: string, ops: RawOp[], options: { baseRevision?: number; children: ChildFact[] }): Promise<MutateResult>;
  draftInput(consoleId: string, input: Pick<UserInput, "kind" | "taskId" | "decisionId" | "text">): Promise<string>;
  discardInput(consoleId: string, id: string): Promise<boolean>;
  takeDrafts(consoleId: string): Promise<UserInput[]>;
  /** Undo takeDrafts for inputs that could not be delivered. */
  returnDrafts(consoleId: string, drafts: UserInput[]): Promise<void>;
  setPriority(consoleId: string, taskId: string, priority: Task["priority"]): Promise<boolean>;
  confirmReview(consoleId: string, id: string): Promise<boolean>;
  addReport(consoleId: string, taskId: string, by: string, text: string): Promise<void>;
  /** Set or clear the "asked in chat" flag. Leaves the revision alone so console writes never conflict. */
  setChatAsk(consoleId: string, value: { at: string; text: string } | null): Promise<void>;
  addArtifact(consoleId: string, taskId: string, by: string, name: string, content: string): Promise<string>;
  readArtifact(consoleId: string, path: string): Promise<{ text: string; truncated: boolean }>;
  readArchived(consoleId: string, batchId: string): Promise<ArchivedBatch | null>;
  /** Resolves once the consoles already on disk are in `knownConsoles`. */
  ready: Promise<void>;
  knownConsoles(): ReadonlySet<string>;
  onChange(listener: Listener): () => void;
}

export function createStore(): Store {
  const boards = new Map<string, Board>();
  const chains = new Map<string, Promise<unknown>>();
  const known = new Set<string>();
  const listeners = new Set<Listener>();

  const ready = readdir(STATE_ROOT)
    .then((names) => names.filter((n) => SAFE_ID.test(n)).forEach((n) => known.add(n)))
    .catch(() => undefined);

  const dirOf = (consoleId: string) => {
    if (!SAFE_ID.test(consoleId)) throw new Error(`Invalid console id: ${consoleId}`);
    return join(STATE_ROOT, consoleId);
  };

  // Serialize every write for one console.
  function serial<T>(consoleId: string, work: () => Promise<T>): Promise<T> {
    const previous = chains.get(consoleId) ?? Promise.resolve();
    const next = previous.then(work, work);
    chains.set(consoleId, next.catch(() => undefined));
    return next;
  }

  async function load(consoleId: string): Promise<Board | null> {
    const cached = boards.get(consoleId);
    if (cached) return cached;
    try {
      const raw = JSON.parse(await readFile(join(dirOf(consoleId), "board.json"), "utf8"));
      const board = boardSchema.parse(raw);
      // A write may have finished while this read was in flight; its board is newer.
      const newer = boards.get(consoleId);
      if (newer) return newer;
      boards.set(consoleId, board);
      known.add(consoleId);
      return board;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async function save(board: Board, by: string, event: unknown): Promise<void> {
    const dir = dirOf(board.consoleId);
    await mkdir(dir, { recursive: true });
    await appendFile(join(dir, "events.jsonl"), `${JSON.stringify({ v: 1, at: board.updatedAt, by, rev: board.revision, event })}\n`);
    const tmp = join(dir, `board.json.${process.pid}.tmp`);
    await writeFile(tmp, JSON.stringify(board, null, 1));
    await rename(tmp, join(dir, "board.json"));
    boards.set(board.consoleId, board);
    known.add(board.consoleId);
    for (const listener of listeners) listener(board.consoleId);
  }

  function blank(consoleId: string, cwd: string): Board {
    return {
      consoleId,
      revision: 0,
      updatedAt: now(),
      project: basename(cwd) || "project",
      batch: null,
      pastBatches: [],
      tasks: [],
      decisions: [],
      inputs: [],
      timeline: [],
      artifactDir: null,
      counters: { task: 0, decision: 0, input: 0, batch: 0, milestone: 0, criterion: 0, review: 0 },
    };
  }

  // Applies console ops to a copy; nothing is written unless every op succeeds.
  function applyOps(source: Board, ops: RawOp[], children: ChildFact[]) {
    const board: Board = structuredClone(source);
    const errors: string[] = [];
    const warnings: string[] = [];
    const created: string[] = [];
    const at = now();
    const archives: ArchivedBatch[] = [];
    const findTask = (id: string | undefined) => board.tasks.find((task) => task.id === id);
    const log = (kind: TimelineEntry["kind"], entry: string, options: { taskId?: string; important?: boolean } = {}) =>
      board.timeline.push({ at, by: "console", kind, text: entry, taskId: options.taskId, important: options.important ?? false });
    const addMilestone = (input: { title: string; target?: string; taskIds?: string[] }): Milestone => {
      board.counters.milestone += 1;
      const milestone: Milestone = {
        id: `M${board.counters.milestone}`,
        title: input.title,
        target: input.target,
        taskIds: input.taskIds ?? [],
        status: "pending",
        createdAt: at,
        updatedAt: at,
      };
      board.batch!.milestones.push(milestone);
      created.push(milestone.id);
      return milestone;
    };

    // Stream mode: close the current period and open the next one. Unfinished tasks, open
    // decisions, pending inputs and tasks whose sub-agents are still open carry over.
    const roll = (end: string, outcome?: string) => {
      const period = board.batch!;
      const live = new Set(children.filter((c) => !c.archived && c.taskId).map((c) => c.taskId!));
      const keep = board.tasks.filter((t) => !isTerminal(t.status) || live.has(t.id));
      const done = board.tasks.filter((t) => t.status === "done");
      const releases = board.timeline.filter((e) => e.kind === "release").length;
      const unfinished = keep.filter((t) => !isTerminal(t.status));
      const summary =
        outcome ??
        [`完成 ${done.length} 项`, releases ? `发布 ${releases} 次` : null, unfinished.length ? `${unfinished.length} 项带入下一周期` : null]
          .filter(Boolean)
          .join("，");
      const closed: Batch = { ...period, status: "finished", finishedAt: end, outcome: summary };
      board.pastBatches.push({ ...closed, done: done.length, total: board.tasks.length });
      // A copy: later ops of the same write keep changing the carried-over tasks and decisions.
      archives.push(
        structuredClone({
          batch: closed,
          tasks: board.tasks,
          decisions: board.decisions,
          inputs: board.inputs.filter((input) => input.status !== "draft"),
          timeline: board.timeline,
        }),
      );
      board.counters.batch += 1;
      const id = `B${board.counters.batch}`;
      const keepIds = new Set(keep.map((t) => t.id));
      board.batch = {
        ...period,
        id,
        criteria: [],
        milestones: period.milestones
          .filter((m) => m.status === "pending")
          .map((m) => ({ ...m, taskIds: m.taskIds.filter((taskId) => keepIds.has(taskId)) })),
        status: "active",
        startedAt: end,
        goAt: end,
        finishedAt: undefined,
        outcome: undefined,
        finishNotes: undefined,
      };
      board.tasks = keep.map((t) => (isTerminal(t.status) ? t : { ...t, carriedFrom: period.id }));
      const ofKept = (taskId?: string) => taskId !== undefined && keepIds.has(taskId);
      board.decisions = board.decisions.filter((d) => d.status === "open" || ofKept(d.taskId));
      board.inputs = board.inputs.filter((i) => i.status === "draft" || i.status === "sent" || ofKept(i.taskId));
      board.timeline = [];
      board.artifactDir = join(ARTIFACT_ROOT, board.project, `${id}-${board.consoleId.slice(0, 8)}`);
      created.push(id);
      log("batch", `新周期 ${id}：上一周期${summary}`, { important: true });
    };
    const due = (batch: Batch | null) => batch?.mode === "stream" && batch.status === "active" && weekStart(at) > weekStart(batch.startedAt);
    // An explicit roll or finish closes the overdue period itself, so its outcome lands on that period.
    const closing = ops.some((raw) => raw.op === "batch.roll" || raw.op === "batch.finish");
    if (due(board.batch) && !closing) roll(new Date(weekStart(at)).toISOString());

    ops.forEach((raw, index) => {
      const where = `ops[${index}] ${raw.op}`;
      const schema = opSchemas[raw.op as OpName];
      if (!schema) {
        errors.push(`${where}: 未知操作。可用：${OP_NAMES.join(", ")}`);
        return;
      }
      const op = raw.op as OpName;
      if (NEEDS_ID.has(op) && !raw.id) {
        errors.push(`${where}: 需要 id`);
        return;
      }
      const parsed = schema.safeParse(raw.data ?? {});
      if (!parsed.success) {
        errors.push(`${where}: data 不合法：${parsed.error.issues.map((i) => `${i.path.join(".") || "data"} ${i.message}`).join("; ")}`);
        return;
      }
      const data = parsed.data as Record<string, any>;
      const needBatch = () => {
        if (board.batch && board.batch.status !== "finished") return true;
        errors.push(`${where}: 没有进行中的批次，先 batch.start`);
        return false;
      };

      switch (op) {
        case "batch.start": {
          if (board.batch && board.batch.status !== "finished") {
            errors.push(`${where}: 批次 ${board.batch.id} 还没收口，先 batch.finish`);
            return;
          }
          if (board.batch) {
            const done = board.tasks.filter((t) => t.status === "done").length;
            board.pastBatches.push({ ...board.batch, done, total: board.tasks.length });
            archives.push({
              batch: board.batch,
              tasks: board.tasks,
              decisions: board.decisions,
              inputs: board.inputs.filter((input) => input.status !== "draft"),
              timeline: board.timeline,
            });
          }
          board.counters.batch += 1;
          board.counters.milestone = 0;
          board.counters.criterion = 0;
          board.counters.review = 0;
          const id = `B${board.counters.batch}`;
          if (data.mission) board.mission = data.mission;
          const stream = data.mode === "stream";
          const go = stream || data.go;
          board.batch = {
            id,
            mode: stream ? "stream" : "batch",
            title: data.title,
            scope: data.scope,
            goal: data.goal,
            criteria: (data.criteria ?? []).map((entry: string, index: number) => ({ id: `C${index + 1}`, text: entry, met: false })),
            milestones: [],
            status: go ? "active" : "planning",
            goAt: go ? at : undefined,
            startedAt: at,
          };
          board.counters.criterion = board.batch.criteria.length;
          board.tasks = [];
          board.decisions = [];
          board.timeline = [];
          board.inputs = board.inputs.filter((input) => input.status === "draft" && !input.taskId && !input.decisionId);
          board.artifactDir = join(ARTIFACT_ROOT, board.project, `${id}-${board.consoleId.slice(0, 8)}`);
          created.push(id);
          for (const milestone of data.milestones ?? []) addMilestone(milestone);
          log(
            "batch",
            stream
              ? `开始流水「${data.title}」：随来随做，每周一自动切换周期`
              : `开始批次 ${id}「${data.title}」：${board.batch.criteria.length} 条验收标准，${board.batch.milestones.length} 个里程碑${go ? "，直接开始调度" : "，先开局对齐"}`,
            { important: true },
          );
          return;
        }
        case "batch.go": {
          if (board.batch?.status !== "planning") {
            errors.push(`${where}: 只有规划中的批次能 batch.go（当前 ${board.batch?.status ?? "无批次"}）`);
            return;
          }
          const open = board.decisions.filter((d) => d.status === "open" && d.mode === "ask");
          if (open.length && !data.assumeOpen) {
            errors.push(
              `${where}: 还有开局问题没答复：${open.map((d) => d.id).join(", ")}。等用户答复；用户明确要先跑时传 assumeOpen=true，未答复的按推荐项执行并转入待复核`,
            );
            return;
          }
          for (const decision of open) {
            const option = decision.options.find((o) => o.key === decision.recommend);
            Object.assign(decision, {
              mode: "review",
              chosen: option ? `${option.key}：${option.label}` : decision.recommend,
              reason: "开局时未答复，按推荐项先执行",
              verdict: "assumed",
            });
          }
          board.batch.status = "active";
          board.batch.goAt = at;
          log(
            "batch",
            `开始调度${open.length ? `，${open.length} 个未答复的开局问题按推荐执行、转入待复核` : ""}${data.note ? `：${data.note}` : ""}`,
            { important: true },
          );
          return;
        }
        case "review.add": {
          if (!needBatch()) return;
          if (data.taskId && !findTask(data.taskId)) {
            errors.push(`${where}: 没有任务 ${data.taskId}`);
            return;
          }
          board.counters.review += 1;
          const decision: Decision = {
            id: `R${board.counters.review}`,
            taskId: data.taskId,
            question: data.question,
            options: data.options ?? [],
            recommend: data.chosen,
            blocking: false,
            mode: "review",
            phase: board.batch!.status === "planning" ? "kickoff" : "run",
            chosen: data.chosen,
            reason: data.reason,
            impact: data.impact,
            status: "open",
            createdAt: at,
          };
          board.decisions.push(decision);
          created.push(decision.id);
          log("decision", `${decision.id} 控制台已决定「${brief(data.question)}」：${data.chosen}（待你复核）`, { taskId: data.taskId, important: true });
          return;
        }
        case "batch.update": {
          if (!needBatch()) return;
          const batch = board.batch!;
          const changed: string[] = [];
          for (const key of ["title", "scope", "goal"] as const) {
            if (data[key] !== undefined && data[key] !== batch[key]) {
              (batch as any)[key] = data[key] === "" ? undefined : data[key];
              changed.push({ title: "标题", scope: "范围", goal: "目标" }[key]);
            }
          }
          if (data.mission !== undefined && data.mission !== board.mission) {
            board.mission = data.mission === "" ? undefined : data.mission;
            changed.push("长期目标");
          }
          if (data.mode && data.mode !== batch.mode) {
            batch.mode = data.mode;
            if (data.mode === "stream" && batch.status === "planning") Object.assign(batch, { status: "active", goAt: at });
            changed.push(data.mode === "stream" ? "为流水模式" : "为批次模式");
          }
          if (changed.length) log("batch", `调整${changed.join("、")}${data.goal ? `：${data.goal}` : data.scope ? `：${data.scope}` : ""}`, { important: true });
          return;
        }
        case "batch.roll": {
          if (!needBatch()) return;
          if (board.batch!.mode !== "stream") {
            errors.push(`${where}: 只有流水模式能 batch.roll；批次模式用 batch.finish`);
            return;
          }
          roll(at, data.outcome);
          return;
        }
        case "batch.finish": {
          if (!needBatch()) return;
          const open = board.tasks.filter((t) => !isTerminal(t.status));
          if (open.length) errors.push(`${where}: 还有未结束的任务：${open.map((t) => `${t.id}(${t.status})`).join(", ")}`);
          const decisions = board.decisions.filter((d) => d.status === "open" && d.mode === "ask");
          if (decisions.length) errors.push(`${where}: 还有未决问题：${decisions.map((d) => d.id).join(", ")}`);
          const inputs = board.inputs.filter((i) => i.status === "sent");
          if (inputs.length) errors.push(`${where}: 还有未确认的用户输入：${inputs.map((i) => i.id).join(", ")}`);
          const soft = computeDrift(board, children)
            .filter((d) => d.kind !== "input_unanswered")
            .map((d) => d.text);
          for (const review of board.decisions) if (review.status === "open" && review.mode === "review") soft.push(`${review.id} 用户还没复核：${review.question}`);
          for (const criterion of board.batch!.criteria) if (!criterion.met) soft.push(`验收标准 ${criterion.id} 未达成：${criterion.text}`);
          for (const milestone of board.batch!.milestones) {
            if (milestone.status === "pending" && !soft.some((t) => t.startsWith(`里程碑 ${milestone.id}「`))) {
              soft.push(`里程碑 ${milestone.id}「${milestone.title}」仍是未到`);
            }
          }
          if (errors.length) return;
          if (soft.length && !data.acknowledgeWarnings) warnings.push(`收口时还有这些未了项，已一并记下：${soft.join("；")}`);
          board.batch = { ...board.batch!, status: "finished", finishedAt: at, outcome: data.outcome, finishNotes: data.acknowledgeWarnings ?? (soft.length ? soft.join("；") : undefined) };
          log("batch", `收口：${data.outcome}`, { important: true });
          return;
        }
        case "task.upsert": {
          if (!needBatch()) return;
          let task = raw.id ? findTask(raw.id) : undefined;
          const before = task ? { status: task.status, stage: task.stage, priority: task.priority } : null;
          if (raw.id && !task) {
            errors.push(`${where}: 没有任务 ${raw.id}（新建时省略 id）`);
            return;
          }
          if (!task) {
            if (!data.title || !data.priority) {
              errors.push(`${where}: 新建任务需要 data.title 和 data.priority`);
              return;
            }
            board.counters.task += 1;
            const sameP = board.tasks.filter((t) => t.priority === data.priority);
            task = {
              id: `T${pad(board.counters.task)}`,
              title: data.title,
              priority: data.priority,
              order: data.order ?? (sameP.length ? Math.max(...sameP.map((t) => t.order)) + 1 : 1),
              status: "queued",
              refs: [],
              addedAfterStart:
                board.batch!.mode !== "stream" && board.tasks.length > 0 && Date.parse(at) - Date.parse(board.batch!.startedAt) > 10 * 60_000,
              evidence: [],
              reports: [],
              artifacts: [],
              createdAt: at,
              updatedAt: at,
              reviewedAt: at,
            };
            board.tasks.push(task);
            created.push(task.id);
            const stream = board.batch!.mode === "stream";
            log("task", `${stream ? "新需求" : task.addedAfterStart ? "追加" : "登记"} ${task.id}「${data.title}」${data.priority}`, {
              taskId: task.id,
              important: stream || task.addedAfterStart,
            });
          }
          if (data.summary !== undefined && data.summary !== (task.summary ?? "")) task.summaryAt = data.summary ? at : undefined;
          for (const key of ["title", "priority", "order", "kind", "stage", "status", "next", "blocker", "summary", "refs"] as const) {
            if (data[key] !== undefined) (task as any)[key] = data[key] === "" ? undefined : data[key];
          }
          if (task.status === "moved_out" && !task.moveOut) {
            errors.push(`${where}: 移出请用 task.move_out，并写明去向和原因`);
            return;
          }
          if (!isTerminal(task.status)) task.moveOut = undefined;
          if (before && before.priority !== task.priority) {
            log("priority", `${task.id} 优先级 ${before.priority} → ${task.priority}`, { taskId: task.id, important: true });
          }
          if (before && task.stage && task.stage !== before.stage) {
            log("stage", `${task.id} 进入${STAGE_LABELS[task.stage]}阶段`, { taskId: task.id });
          }
          if (before ? task.status !== before.status : task.status !== "queued") {
            const label = STATUS_LABELS[task.status];
            const why = ["blocked", "waiting_user", "waiting_external"].includes(task.status) && task.blocker ? `：${task.blocker}` : "";
            const verb = task.status === "working" ? "开始进行" : task.status === "queued" ? "退回排队" : label;
            log("status", `${task.id}「${task.title}」${verb}${why}`, {
              taskId: task.id,
              important: !["working", "queued"].includes(task.status),
            });
          }
          task.updatedAt = at;
          task.reviewedAt = at;
          return;
        }
        case "task.evidence":
        case "task.move_out":
        case "task.reviewed":
        case "artifact.add": {
          const task = findTask(raw.id);
          if (!task) {
            errors.push(`${where}: 没有任务 ${raw.id}`);
            return;
          }
          if (op === "task.evidence") task.evidence.push({ at, by: "console", text: data.text, link: data.link });
          if (op === "task.move_out") {
            task.moveOut = { to: data.to, reason: data.reason };
            task.status = data.to === "drop" ? "dropped" : "moved_out";
            const dest = { console: "单独开控制台", later: "以后做", drop: "放弃" }[data.to as "console" | "later" | "drop"];
            log("status", `${task.id} 移出本批（${dest}）：${data.reason}`, { taskId: task.id, important: true });
          }
          if (op === "artifact.add") task.artifacts.push({ name: data.name, path: data.path, at, by: "console" });
          task.updatedAt = at;
          task.reviewedAt = at;
          return;
        }
        case "decision.open": {
          if (!needBatch()) return;
          if (data.taskId && !findTask(data.taskId)) {
            errors.push(`${where}: 没有任务 ${data.taskId}`);
            return;
          }
          if (!data.options.some((o: { key: string }) => o.key === data.recommend)) {
            errors.push(`${where}: recommend 必须是某个选项的 key`);
            return;
          }
          board.counters.decision += 1;
          const decision: Decision = {
            id: `D${board.counters.decision}`,
            taskId: data.taskId,
            question: data.question,
            options: data.options,
            recommend: data.recommend,
            blocking: data.blocking ?? false,
            mode: "ask",
            phase: board.batch!.status === "planning" ? "kickoff" : "run",
            status: "open",
            createdAt: at,
          };
          board.decisions.push(decision);
          created.push(decision.id);
          log("decision", `${decision.id} 待你决定「${brief(decision.question)}」：${decision.question}`, { taskId: decision.taskId, important: true });
          return;
        }
        case "decision.close": {
          const decision = board.decisions.find((d) => d.id === raw.id);
          if (!decision) {
            errors.push(`${where}: 没有待决问题 ${raw.id}`);
            return;
          }
          Object.assign(decision, {
            status: "closed",
            answer: data.answer,
            note: data.note,
            closedAt: at,
            verdict: decision.mode === "review" ? "corrected" : "answered",
          });
          log("decision", `${decision.id}「${brief(decision.question)}」${decision.mode === "review" ? "按你的更正调整" : "已定"}：${data.answer}${data.note ? `（${data.note}）` : ""}`, { taskId: decision.taskId, important: true });
          return;
        }
        case "input.ack":
        case "input.reply": {
          const input = board.inputs.find((i) => i.id === raw.id);
          if (!input || input.status === "draft") {
            errors.push(`${where}: 没有已送达的用户输入 ${raw.id}`);
            return;
          }
          input.status = op === "input.reply" ? "replied" : "acked";
          if (op === "input.reply") input.reply = data.text;
          input.doneAt = at;
          return;
        }
        case "criterion.upsert": {
          if (!needBatch()) return;
          const batch = board.batch!;
          let criterion = raw.id ? batch.criteria.find((c) => c.id === raw.id) : undefined;
          if (raw.id && !criterion) {
            errors.push(`${where}: 没有验收标准 ${raw.id}（新建时省略 id）`);
            return;
          }
          if (!criterion) {
            if (!data.text) {
              errors.push(`${where}: 新建验收标准需要 data.text`);
              return;
            }
            board.counters.criterion += 1;
            criterion = { id: `C${board.counters.criterion}`, text: data.text, met: false };
            batch.criteria.push(criterion);
            created.push(criterion.id);
            log("criterion", `新增验收标准 ${criterion.id}：${data.text}`, { important: true });
          } else if (data.text) criterion.text = data.text;
          if (data.evidence !== undefined) criterion.evidence = data.evidence || undefined;
          if (data.met !== undefined && data.met !== criterion.met) {
            criterion.met = data.met;
            criterion.metAt = data.met ? at : undefined;
            log("criterion", `${criterion.id} ${data.met ? "达成" : "改回未达成"}：${criterion.text}${data.evidence ? `（${data.evidence}）` : ""}`, {
              important: true,
            });
          }
          return;
        }
        case "milestone.upsert": {
          if (!needBatch()) return;
          const batch = board.batch!;
          let milestone = raw.id ? batch.milestones.find((m) => m.id === raw.id) : undefined;
          if (raw.id && !milestone) {
            errors.push(`${where}: 没有里程碑 ${raw.id}（新建时省略 id）`);
            return;
          }
          const unknown = (data.taskIds ?? []).filter((id: string) => !findTask(id));
          if (unknown.length) {
            errors.push(`${where}: taskIds 里有看板上没有的任务：${unknown.join(", ")}`);
            return;
          }
          if (!milestone) {
            if (!data.title) {
              errors.push(`${where}: 新建里程碑需要 data.title`);
              return;
            }
            milestone = addMilestone({ title: data.title, target: data.target, taskIds: data.taskIds });
            log("milestone", `设立里程碑 ${milestone.id}：${data.title}${data.target ? `（${data.target}）` : ""}`);
          } else {
            for (const key of ["title", "target", "taskIds"] as const) if (data[key] !== undefined) (milestone as any)[key] = data[key];
          }
          if (data.note !== undefined) milestone.note = data.note || undefined;
          if (data.status && data.status !== milestone.status) {
            milestone.status = data.status;
            milestone.reachedAt = data.status === "reached" ? at : undefined;
            log("milestone", `${milestone.id}「${milestone.title}」${MILESTONE_STATUS_LABELS[data.status as Milestone["status"]]}${data.note ? `：${data.note}` : ""}`, {
              important: true,
            });
          }
          milestone.updatedAt = at;
          return;
        }
        case "event.log": {
          if (!needBatch()) return;
          if (data.taskId && !findTask(data.taskId)) {
            errors.push(`${where}: 没有任务 ${data.taskId}`);
            return;
          }
          log(data.kind ?? "note", data.text, { taskId: data.taskId, important: true });
          return;
        }
      }
    });
    if (board.timeline.length > TIMELINE_CAP) board.timeline = board.timeline.slice(-TIMELINE_CAP);
    if (!errors.length) {
      board.revision += 1;
      board.updatedAt = at;
    }
    return { board, errors, warnings, created, archives };
  }

  async function userWrite<T>(consoleId: string, event: unknown, change: (board: Board) => T): Promise<T> {
    return serial(consoleId, async () => {
      const board = await load(consoleId);
      if (!board) throw new Error("这个控制台还没有看板");
      const next = structuredClone(board);
      const result = change(next);
      next.revision += 1;
      next.updatedAt = now();
      await save(next, "user", event);
      return result;
    });
  }

  const artifactPath = (board: Board, name: string) => {
    if (!board.artifactDir) throw new Error("没有进行中的批次，产物目录未建立");
    const safe = name.replace(/[\\/]+/g, "_").replace(/^\.+/, "").slice(0, 120) || "artifact.md";
    return join(board.artifactDir, safe);
  };

  return {
    read: load,
    async ensure(consoleId, cwd) {
      return serial(consoleId, async () => {
        const existing = await load(consoleId);
        if (existing) return existing;
        const board = blank(consoleId, cwd);
        await save(board, "plugin", { type: "create" });
        return board;
      });
    },
    async mutate(consoleId, by, ops, { baseRevision, children }) {
      return serial(consoleId, async () => {
        const board = await load(consoleId);
        if (!board) return { ok: false, board: null, errors: ["这个控制台还没有看板"], warnings: [], created: [] };
        if (baseRevision !== undefined && baseRevision !== board.revision) {
          return {
            ok: false,
            board,
            errors: [`看板已变化（当前 revision ${board.revision}，你给的是 ${baseRevision}），先 console_read 再写`],
            warnings: [],
            created: [],
          };
        }
        const result = applyOps(board, ops, children);
        if (result.errors.length) return { ok: false, board, errors: result.errors, warnings: [], created: [] };
        if (result.archives.length) {
          const dir = join(dirOf(consoleId), "batches");
          await mkdir(dir, { recursive: true });
          for (const archive of result.archives) {
            await writeFile(join(dir, `${archive.batch.id}.json`), JSON.stringify(archive, null, 1));
          }
        }
        await save(result.board, by, { type: "mutate", ops });
        return { ok: true, board: result.board, errors: [], warnings: result.warnings, created: result.created };
      });
    },
    async draftInput(consoleId, input) {
      return userWrite(consoleId, { type: "input.draft", input }, (board) => {
        if (!INPUT_KINDS.includes(input.kind)) throw new Error("bad kind");
        board.counters.input += 1;
        const id = `N${board.counters.input}`;
        board.inputs.push({ id, ...input, status: "draft", createdAt: now() });
        return id;
      });
    },
    async discardInput(consoleId, id) {
      return userWrite(consoleId, { type: "input.discard", id }, (board) => {
        const before = board.inputs.length;
        board.inputs = board.inputs.filter((i) => !(i.id === id && i.status === "draft"));
        return board.inputs.length < before;
      });
    },
    async takeDrafts(consoleId) {
      return userWrite(consoleId, { type: "input.send" }, (board) => {
        const at = now();
        const drafts = board.inputs.filter((i) => i.status === "draft");
        for (const input of drafts) Object.assign(input, { status: "sent", sentAt: at });
        if (drafts.length && board.batch && board.batch.status !== "finished") {
          const counts = new Map<string, number>();
          for (const input of drafts) counts.set(INPUT_KIND_LABELS[input.kind], (counts.get(INPUT_KIND_LABELS[input.kind]) ?? 0) + 1);
          board.timeline.push({
            at,
            by: "user",
            kind: "input",
            text: `你发来 ${drafts.length} 条：${[...counts].map(([k, n]) => `${k} ${n}`).join("，")}`,
            important: true,
          });
        }
        return structuredClone(drafts);
      });
    },
    async returnDrafts(consoleId, drafts) {
      const ids = new Set(drafts.map((d) => d.id));
      const sentAt = drafts[0]?.sentAt;
      await userWrite(consoleId, { type: "input.send_failed", ids: [...ids] }, (board) => {
        for (const input of board.inputs) {
          if (ids.has(input.id) && input.status === "sent") Object.assign(input, { status: "draft", sentAt: undefined });
        }
        board.timeline = board.timeline.filter((e) => !(e.kind === "input" && e.at === sentAt));
      });
    },
    async setPriority(consoleId, taskId, priority) {
      return userWrite(consoleId, { type: "task.priority", taskId, priority }, (board) => {
        const task = board.tasks.find((t) => t.id === taskId);
        if (!task || task.priority === priority) return false;
        const from = task.priority;
        task.priority = priority;
        task.updatedAt = now();
        board.timeline.push({ at: now(), by: "user", kind: "priority", text: `你把 ${taskId} 从 ${from} 调为 ${priority}`, taskId, important: true });
        board.counters.input += 1;
        board.inputs.push({
          id: `N${board.counters.input}`,
          kind: "priority",
          taskId,
          text: `把 ${taskId} 从 ${from} 调为 ${priority}`,
          status: "draft",
          createdAt: now(),
        });
        return true;
      });
    },
    async confirmReview(consoleId, id) {
      return userWrite(consoleId, { type: "review.confirm", id }, (board) => {
        const decision = board.decisions.find((d) => d.id === id && d.mode === "review" && d.status === "open");
        if (!decision) return false;
        Object.assign(decision, { status: "closed", verdict: "confirmed", closedAt: now() });
        board.timeline.push({
          at: now(),
          by: "user",
          kind: "decision",
          text: `你确认了 ${id}「${brief(decision.question)}」：${decision.chosen ?? ""}`,
          taskId: decision.taskId,
          important: true,
        });
        return true;
      });
    },
    async setChatAsk(consoleId, value) {
      await serial(consoleId, async () => {
        const board = await load(consoleId);
        if (!board || (board.chatAsk ?? null) === value) return;
        if (board.chatAsk && value && board.chatAsk.text === value.text) return;
        const next = { ...structuredClone(board), chatAsk: value };
        await save(next, "plugin", { type: "chat_ask", value });
      });
    },
    async addReport(consoleId, taskId, by, reportText) {
      await serial(consoleId, async () => {
        const board = await load(consoleId);
        const next = board && structuredClone(board);
        const task = next?.tasks.find((t) => t.id === taskId);
        if (!next || !task) throw new Error(`看板上没有任务 ${taskId}`);
        task.reports.push({ at: now(), by, text: reportText });
        task.updatedAt = now();
        next.revision += 1;
        next.updatedAt = now();
        await save(next, by, { type: "report", taskId, text: reportText });
      });
    },
    async addArtifact(consoleId, taskId, by, name, content) {
      return serial(consoleId, async () => {
        const board = await load(consoleId);
        const next = board && structuredClone(board);
        const task = next?.tasks.find((t) => t.id === taskId);
        if (!next || !task) throw new Error(`看板上没有任务 ${taskId}`);
        // Tasks share the batch directory: keep another task's file of the same name.
        const plain = artifactPath(next, name);
        const taken = next.tasks.some((t) => t.id !== taskId && t.artifacts.some((a) => a.path === plain));
        const path = taken ? artifactPath(next, `${taskId}-${name}`) : plain;
        await mkdir(next.artifactDir!, { recursive: true });
        await writeFile(path, content);
        task.artifacts = task.artifacts.filter((a) => a.path !== path);
        task.artifacts.push({ name, path, at: now(), by, bytes: Buffer.byteLength(content) });
        task.reports.push({ at: now(), by, text: `提交产物 ${name}` });
        next.timeline.push({ at: now(), by, kind: "artifact", text: `${taskId} 提交产物 ${name}`, taskId, important: false });
        task.updatedAt = now();
        next.revision += 1;
        next.updatedAt = now();
        await save(next, by, { type: "artifact", taskId, name, path });
        return path;
      });
    },
    async readArtifact(consoleId, path) {
      const board = await load(consoleId);
      const allowed = board?.tasks.some((t) => t.artifacts.some((a) => a.path === path));
      const inDir = board?.artifactDir && resolve(path).startsWith(resolve(board.artifactDir) + sep);
      if (!allowed && !inDir) throw new Error("只能读取看板登记过的产物");
      const buffer = await readFile(path);
      const limit = 256 * 1024;
      return { text: buffer.subarray(0, limit).toString("utf8"), truncated: buffer.length > limit };
    },
    async readArchived(consoleId, batchId) {
      if (!SAFE_ID.test(batchId)) throw new Error(`Invalid batch id: ${batchId}`);
      try {
        const raw = JSON.parse(await readFile(join(dirOf(consoleId), "batches", `${batchId}.json`), "utf8"));
        return archivedBatchSchema.parse(raw);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
    },
    ready,
    knownConsoles: () => known,
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
