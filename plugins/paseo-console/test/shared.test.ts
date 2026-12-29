// shared/drift.ts, shared/attention.ts, shared/model.ts and server/chat-ask.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chatQuestion } from "../server/chat-ask";
import { deriveAttention } from "../shared/attention";
import { computeDrift, driftSeverity } from "../shared/drift";
import { activityOf, type Decision, isTerminal, periodLabel, readMarker, sortTasks, type UserInput, weekStart } from "../shared/model";
import { board, child, taskOf } from "./helpers";

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const decision = (id: string, data: Partial<Decision> = {}): Decision => ({
  id,
  question: "q",
  options: [],
  recommend: "A",
  blocking: false,
  mode: "ask",
  phase: "run",
  status: "open",
  createdAt: "2031-01-01T00:00:00.000Z",
  ...data,
});
const input = (id: string, data: Partial<UserInput> = {}): UserInput => ({
  id,
  kind: "note",
  text: "x",
  status: "sent",
  createdAt: ago(0),
  ...data,
});
const kinds = (...args: Parameters<typeof computeDrift>) => computeDrift(...args).map((d) => d.kind);

test("drift: a board that matches reality has none", () => {
  const b = board({ tasks: [taskOf("T01", { status: "working" })] });
  assert.deepEqual(computeDrift(b, [child({ status: "running" })]), []);
});

test("drift: sub-agents without a task on the board", () => {
  const b = board({ tasks: [taskOf("T01")] });
  const [none, gone] = computeDrift(b, [child({ taskId: null, title: null, status: "running" }), child({ taskId: "T09", status: "running" })]);
  assert.equal(none.kind, "unassigned_child");
  assert.match(none.text, /worker-a.*没有任务 label/);
  assert.match(gone.text, /T09 不在看板上/);
  assert.deepEqual(computeDrift(b, [child({ taskId: null, archived: true })]), []);
});

test("drift: a stopped sub-agent or a report the console has not looked at", () => {
  const tasks = [taskOf("T01", { status: "waiting_external", reports: [{ at: ago(1), by: "worker", text: "x" }] })];
  const stopped = child({ updatedAt: ago(1) });
  assert.deepEqual(kinds(board({ tasks }), [stopped]), ["unregistered_report", "unregistered_report"]);
  assert.deepEqual(kinds(board({ tasks: [{ ...tasks[0], reviewedAt: ago(0) }] }), [stopped]), []);
  assert.deepEqual(kinds(board({ tasks: [taskOf("T01")] }), [child({ status: "running", updatedAt: ago(1) })]), []);
});

test("drift: the grace period hides bookkeeping lag for five minutes only", () => {
  const at = (minutes: number) =>
    board({ tasks: [taskOf("T01", { status: "working", updatedAt: ago(minutes), reports: [{ at: ago(minutes), by: "w", text: "x" }] })] });
  assert.deepEqual(kinds(at(1), []), ["unregistered_report", "working_without_agent"]);
  assert.deepEqual(kinds(at(1), [], { grace: true }), []);
  assert.deepEqual(kinds(at(6), [], { grace: true }), ["unregistered_report", "working_without_agent"]);
});

test("drift: waiting for the user needs a question or message on the way", () => {
  const tasks = [taskOf("T01", { status: "waiting_user" })];
  assert.deepEqual(kinds(board({ tasks }), []), ["waiting_user_without_question"]);
  assert.deepEqual(kinds(board({ tasks, decisions: [decision("D1", { taskId: "T01" })] }), []), []);
  assert.deepEqual(kinds(board({ tasks, inputs: [input("N1", { taskId: "T01", status: "draft" })] }), []), []);
  assert.deepEqual(kinds(board({ tasks, inputs: [input("N1", { taskId: "T01", status: "acked" })] }), []), ["waiting_user_without_question"]);
});

test("drift: a finished task with sub-agents left, unless it moved elsewhere", () => {
  assert.deepEqual(kinds(board({ tasks: [taskOf("T01", { status: "done" })] }), [child()]), ["terminal_with_live_agent"]);
  assert.deepEqual(kinds(board({ tasks: [taskOf("T01", { status: "done" })] }), [child({ archived: true })]), []);
  assert.deepEqual(kinds(board({ tasks: [taskOf("T01", { status: "moved_out" })] }), [child()]), []);
});

test("drift: dispatching before the kickoff question of that task is answered", () => {
  const planning = (taskId?: string) => {
    const b = board({ tasks: [taskOf("T01"), taskOf("T02")], decisions: [decision("D1", { taskId, phase: "kickoff" })] });
    b.batch!.status = "planning";
    return b;
  };
  const running = (data = {}) => child({ status: "running", ...data });
  assert.deepEqual(kinds(planning("T01"), [running()]), ["dispatch_before_go"]);
  assert.deepEqual(kinds(planning(), [running({ taskId: "T02", role: "deployer" })]), ["dispatch_before_go"]);
  assert.deepEqual(kinds(planning("T01"), [running({ taskId: "T02" })]), []);
  assert.deepEqual(kinds(planning("T01"), [running({ role: "investigator" })]), [], "read-only work may start early");
  const active = planning("T01");
  active.batch!.status = "active";
  assert.deepEqual(kinds(active, [running()]), []);
});

test("drift: a milestone whose tasks are all finished waits to be marked", () => {
  const b = board({ tasks: [taskOf("T01", { status: "done" }), taskOf("T02")] });
  const milestone = { id: "M1", title: "Half", taskIds: ["T01"], status: "pending" as const, createdAt: ago(9), updatedAt: ago(9) };
  b.batch!.milestones = [milestone];
  assert.deepEqual(kinds(b, []), ["milestone_ready"]);
  b.batch!.milestones = [{ ...milestone, taskIds: ["T01", "T02"] }, { ...milestone, taskIds: [] }, { ...milestone, status: "missed" }];
  assert.deepEqual(kinds(b, []), []);
});

test("drift: a sent message is flagged after ten minutes", () => {
  const sent = (minutes: number) => board({ inputs: [input("N1", { createdAt: ago(60), sentAt: ago(minutes) })] });
  assert.deepEqual(kinds(sent(9), []), []);
  assert.deepEqual(kinds(sent(11), []), ["input_unanswered"]);
  assert.equal(driftSeverity("input_unanswered"), "warn");
  assert.equal(driftSeverity("working_without_agent"), "info");
});

test("attention: every open decision is in exactly one place", () => {
  const att = deriveAttention(
    board({
      decisions: [
        decision("D1"),
        decision("D2"),
        decision("D3"),
        decision("D4", { status: "closed" }),
        decision("R1", { mode: "review" }),
        decision("R2", { mode: "review" }),
      ],
      inputs: [
        input("N1", { kind: "answer", decisionId: "D2", status: "draft" }),
        input("N2", { kind: "answer", decisionId: "D3" }),
        input("N3", { kind: "correct", decisionId: "R2" }),
        // Notes and explain requests are not answers.
        input("N4", { kind: "explain", decisionId: "D1" }),
        input("N5", { kind: "note", decisionId: "R1", status: "draft" }),
      ],
    }),
  );
  assert.deepEqual(att.asks.map((d) => d.id), ["D1"]);
  assert.deepEqual(att.reviews.map((d) => d.id), ["R1"]);
  assert.deepEqual(att.drafted.map((d) => d.decision.id), ["D2"]);
  assert.deepEqual(att.waiting.map((d) => d.decision.id), ["D3", "R2"]);
  assert.deepEqual(att.drafts.map((i) => i.id), ["N1", "N5"]);
});

test("attention: blocking asks first, then kickoff, then oldest", () => {
  const late = "2031-01-02T00:00:00.000Z";
  const att = deriveAttention(
    board({ decisions: [decision("D1", { createdAt: late }), decision("D2"), decision("D3", { phase: "kickoff", createdAt: late }), decision("D4", { blocking: true, createdAt: late })] }),
  );
  assert.deepEqual(att.asks.map((d) => d.id), ["D4", "D3", "D2", "D1"]);
});

test("attention: a question in chat counts only while nothing on the board is asked", () => {
  const chatAsk = { at: ago(1), text: "Ship it?" };
  assert.deepEqual(deriveAttention(board({ chatAsk })).chat, chatAsk);
  assert.equal(deriveAttention(board({ chatAsk, decisions: [decision("D1")] })).chat, null);
  const finished = board({ chatAsk });
  finished.batch!.status = "finished";
  assert.equal(deriveAttention(finished).chat, null);
  assert.equal(deriveAttention(board()).chat, null);
});

test("chatQuestion finds a question for the user at the end of a reply", () => {
  assert.equal(chatQuestion("已经改完。\n\n要不要现在发布？"), "要不要现在发布？");
  assert.equal(chatQuestion("请选择：\n1. 先发布吗？\n- 再等等?"), "先发布吗？再等等?");
  assert.equal(chatQuestion("a？\n\n请看 b？c？d？e？"), "c？d？e？");
});

test("chatQuestion ignores statements, code, quotes, older paragraphs and rhetorical questions", () => {
  for (const reply of [
    "",
    "已经发布，请查看。",
    "```\n是否继续？\n```\n完成。",
    "> 你要发布吗？\n已处理。",
    "你要发布吗？\n\n已处理。\n\n全部完成。",
    "为什么慢？因为没有索引。",
  ]) {
    assert.equal(chatQuestion(reply), null, reply);
  }
});

test("chatQuestion shortens a very long question", () => {
  const text = chatQuestion(`请确认${"长".repeat(400)}？`)!;
  assert.equal(text.length, 240);
  assert.ok(text.endsWith("…"));
});

test("readMarker accepts only a well-formed marker", () => {
  const marker = { role: "console", since: "2031-01-01T00:00:00.000Z", scope: "demo" };
  assert.deepEqual(readMarker({ "paseo-console": marker }), marker);
  for (const bad of [null, undefined, {}, { "paseo-console": "console" }, { "paseo-console": { role: "boss", since: "x" } }]) {
    assert.equal(readMarker(bad), null);
  }
});

test("weekStart is local Monday midnight, across months", () => {
  const monday = new Date(2031, 0, 27).getTime();
  assert.equal(weekStart(new Date(monday).toISOString()), monday);
  assert.equal(weekStart(new Date(2031, 1, 2, 23, 59).toISOString()), monday, "Sunday belongs to the week before");
  assert.equal(weekStart(new Date(2031, 1, 3).toISOString()), new Date(2031, 1, 3).getTime());
});

test("periodLabel shows the last day inside the period", () => {
  const iso = (...date: [number, number, number, number?]) => new Date(...(date as [number, number, number])).toISOString();
  assert.equal(periodLabel({ startedAt: iso(2031, 0, 6) }), "1/6 起");
  assert.equal(periodLabel({ startedAt: iso(2031, 0, 6), finishedAt: iso(2031, 0, 13) }), "1/6–1/12");
  assert.equal(periodLabel({ startedAt: iso(2031, 0, 6), finishedAt: iso(2031, 0, 7) }), "1/6");
  assert.equal(periodLabel({ startedAt: iso(2031, 0, 6), finishedAt: iso(2031, 0, 6) }), "1/6");
});

test("activityOf merges reports by time and marks the unreviewed ones", () => {
  const b = board({
    timeline: [{ at: "2031-01-01T02:00:00.000Z", by: "console", kind: "note", text: "note", important: true }],
    tasks: [
      taskOf("T01", {
        reviewedAt: "2031-01-01T02:00:00.000Z",
        reports: [
          { at: "2031-01-01T03:00:00.000Z", by: "w", text: "new" },
          { at: "2031-01-01T01:00:00.000Z", by: "w", text: "old" },
          { at: "2031-01-01T04:00:00.000Z", by: "w", text: "提交产物 plan.md" },
        ],
      }),
    ],
  });
  assert.deepEqual(activityOf(b).map((e) => [e.text, e.important]), [["T01 old", false], ["note", true], ["T01 new", true]]);
});

test("sortTasks orders by priority, order, id and leaves its input alone", () => {
  const list = [taskOf("T04"), taskOf("T02"), taskOf("T03", { order: 0 }), taskOf("T01", { priority: "P2" }), taskOf("T05", { priority: "P0", order: 9 })];
  assert.deepEqual(sortTasks(list).map((t) => t.id), ["T05", "T03", "T02", "T04", "T01"]);
  assert.equal(list[0].id, "T04");
  assert.deepEqual((["queued", "done", "moved_out", "dropped", "blocked"] as const).map(isTerminal), [false, true, true, true, false]);
});
