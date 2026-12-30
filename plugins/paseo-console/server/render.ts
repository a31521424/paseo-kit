import { computeDrift } from "../shared/drift";
import {
  type Board,
  type ChildFact,
  EVENT_KIND_LABELS,
  INPUT_KIND_LABELS,
  isTerminal,
  KIND_LABELS,
  MILESTONE_STATUS_LABELS,
  periodLabel,
  sortTasks,
  STAGE_LABELS,
  STATUS_LABELS,
} from "../shared/model";

const pad = (n: number) => String(n).padStart(2, "0");
// Local time (the daemon's timezone), not the UTC ISO string.
const short = (iso: string) => {
  const d = new Date(iso);
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** Compact text view of the board for the console. */
export function renderBoard(board: Board, children: ChildFact[], view: "board" | "inputs" | "facts", taskIds?: string[]): string {
  const lines: string[] = [];
  const batch = board.batch;
  lines.push(`revision ${board.revision} · 项目 ${board.project}`);
  if (board.mission) lines.push(`长期目标：${board.mission}`);
  if (!batch) {
    lines.push(
      "还没有批次。有边界的一批事：console_mutate ops=[{op:\"batch.start\", data:{title, scope, goal, criteria, milestones}}]；持续接需求：batch.start data{mode:\"stream\", title, scope, mission}。",
    );
    return lines.join("\n");
  }
  const tasks = sortTasks(board.tasks);
  const done = tasks.filter((t) => t.status === "done").length;
  const p0 = tasks.filter((t) => t.priority === "P0");
  if (batch.mode === "stream") {
    const carried = tasks.filter((t) => t.carriedFrom && !isTerminal(t.status)).length;
    const open = tasks.filter((t) => !isTerminal(t.status)).length;
    lines.push(
      `流水「${batch.title}」${batch.status === "finished" ? `已结束：${batch.outcome}` : `当前周期 ${batch.id}（${periodLabel(batch)}，每周一自动切换）`} · 本周期完成 ${done} · 未结束 ${open}${carried ? `（其中 ${carried} 项从上周期带入）` : ""}`,
    );
    lines.push(`范围：${batch.scope}`);
    if (!board.mission) lines.push("长期目标：（未填，用 batch.update mission 补上）");
    if (batch.goal) lines.push(`当前重点：${batch.goal}`);
  } else {
    lines.push(
      `批次 ${batch.id}「${batch.title}」${batch.status === "planning" ? "开局对齐中（未开始调度）" : batch.status === "active" ? "进行中" : `已收口：${batch.outcome}`} · 完成 ${done}/${tasks.length} · P0 ${p0.filter((t) => t.status === "done").length}/${p0.length}`,
    );
    lines.push(`范围：${batch.scope}`);
    lines.push(batch.goal ? `本批目标：${batch.goal}` : "本批目标：（未填，用 batch.update 补上）");
    if (batch.criteria.length) {
      const met = batch.criteria.filter((c) => c.met).length;
      lines.push(`验收标准 ${met}/${batch.criteria.length}：`);
      for (const c of batch.criteria) lines.push(`- ${c.met ? "[x]" : "[ ]"} ${c.id} ${c.text}${c.evidence ? `（${c.evidence}）` : ""}`);
    } else lines.push("验收标准：（未填，用 criterion.upsert 补上）");
  }
  if (batch.milestones.length) {
    lines.push("里程碑：");
    for (const m of batch.milestones) {
      const linked = board.tasks.filter((t) => m.taskIds.includes(t.id));
      const progress = linked.length ? ` 任务 ${linked.filter((t) => t.status === "done").length}/${linked.length}` : "";
      lines.push(`- ${m.id} [${MILESTONE_STATUS_LABELS[m.status]}] ${m.title}${m.target ? `（${m.target}）` : ""}${progress}`);
    }
  }
  if (board.artifactDir) lines.push(`产物目录（仓库外）：${board.artifactDir}`);

  const pending = board.inputs.filter((i) => i.status === "sent");
  if (pending.length) {
    lines.push("", "## 待处理的用户输入（处理后 input.ack 或 input.reply）");
    for (const input of pending) {
      lines.push(`- ${input.id} [${INPUT_KIND_LABELS[input.kind]}]${input.taskId ? ` ${input.taskId}` : ""}${input.decisionId ? ` ${input.decisionId}` : ""}：${input.text}`);
    }
  }
  if (view === "inputs") return lines.join("\n");

  const drift = computeDrift(board, children);
  if (drift.length) {
    lines.push("", "## 看板与实际不一致");
    for (const item of drift) lines.push(`- ${item.text}`);
  }
  const open = board.decisions.filter((d) => d.status === "open" && d.mode === "ask");
  if (open.length) {
    lines.push("", "## 未决问题（等用户答复）");
    for (const d of open) lines.push(`- ${d.id}${d.taskId ? ` (${d.taskId})` : ""}${d.blocking ? " [阻塞]" : ""}${d.phase === "kickoff" ? " [开局]" : ""}：${d.question} 推荐 ${d.recommend}`);
  }
  const reviews = board.decisions.filter((d) => d.status === "open" && d.mode === "review");
  if (reviews.length) {
    lines.push("", "## 待用户复核（你已决定，工作照常推进）");
    for (const d of reviews) lines.push(`- ${d.id}${d.taskId ? ` (${d.taskId})` : ""}：${d.question} → ${d.chosen}`);
  }

  if (view === "board" && !taskIds?.length) {
    const recent = board.timeline.filter((e) => e.important).slice(-8);
    if (recent.length) {
      lines.push("", "## 近期关键事件");
      for (const e of recent) lines.push(`- ${short(e.at)} [${EVENT_KIND_LABELS[e.kind]}] ${e.text}`);
    }
  }

  if (view === "board") {
    lines.push("", "## 任务");
    const selected = taskIds?.length ? tasks.filter((t) => taskIds.includes(t.id)) : tasks;
    for (const task of selected) {
      const terminal = isTerminal(task.status);
      const stage = task.stage ? ` · ${STAGE_LABELS[task.stage]}` : "";
      const kind = task.kind ? ` · ${KIND_LABELS[task.kind]}` : "";
      const carried = task.carriedFrom && !terminal ? ` · 自 ${task.carriedFrom} 带入` : "";
      lines.push(`- ${task.id} ${task.priority} [${STATUS_LABELS[task.status]}${stage}${kind}${carried}] ${task.title}`);
      if (terminal && !taskIds?.length) continue;
      if (task.next) lines.push(`  下一步：${task.next}`);
      if (task.summaryAt) {
        const stale = task.evidence.concat(task.reports).some((e) => e.at > task.summaryAt!);
        lines.push(`  进展摘要：${short(task.summaryAt)} 更新${stale ? "，之后有新证据或上报，需要时重写" : ""}`);
        if (taskIds?.length) lines.push(...task.summary!.split("\n").map((l) => `    ${l}`));
      } else if (!terminal && task.status !== "queued") lines.push("  进展摘要：未写");
      if (task.blocker) lines.push(`  等：${task.blocker}`);
      if (task.moveOut) lines.push(`  移出（${task.moveOut.to}）：${task.moveOut.reason}`);
      const lastEvidence = task.evidence.slice(taskIds?.length ? -10 : -2);
      for (const e of lastEvidence) lines.push(`  证据 ${short(e.at)}：${e.text}${e.link ? ` ${e.link}` : ""}`);
      const fresh = task.reports.filter((r) => r.at > task.reviewedAt);
      for (const r of fresh) lines.push(`  上报 ${short(r.at)}（${r.by.slice(0, 8)}）：${r.text}`);
      for (const a of task.artifacts.slice(-5)) lines.push(`  产物：${a.name} ${a.path}`);
      const notes = board.inputs.filter((i) => i.taskId === task.id && (i.status === "replied" || i.status === "acked"));
      if (taskIds?.length) for (const n of notes) lines.push(`  ${n.id} 用户：${n.text}${n.reply ? ` → 回复：${n.reply}` : ""}`);
    }
  }

  lines.push("", "## 子 agent");
  const live = children.filter((c) => !c.archived);
  if (!live.length) lines.push("- （没有未归档的子 agent）");
  for (const c of live) {
    lines.push(`- ${c.agentId.slice(0, 8)} ${c.taskId ?? "未归属"} ${c.role ?? ""} ${c.status}${c.attention ? `/${c.attention}` : ""} 「${c.title ?? ""}」`);
  }
  return lines.join("\n");
}
