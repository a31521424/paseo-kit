import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import { test } from "node:test";
import { createStore, OP_NAMES, type RawOp } from "../server/store";
import { ARTIFACTS, ask, boardFile, child, newId, PLAN, readDisk, readEvents, setup, START, STATE, STREAM, task } from "./helpers";

test("the suite writes under a throwaway home, never the live directories", async () => {
  assert.notEqual(homedir(), userInfo().homedir);
  assert.ok(STATE.startsWith(process.env.PASEO_CONSOLE_TEST_HOME!));
  const h = await setup([START, task("Paint the shed")]);
  // The store resolved the same directory the helpers read, so it really is redirected.
  assert.equal((await readDisk(h.id)).consoleId, h.id);
  const path = await h.store.addArtifact(h.id, "T01", "worker", "plan.md", "x");
  assert.ok(path.startsWith(ARTIFACTS));
});

test("ensure creates a blank board once and names it after the working directory", async () => {
  const store = createStore();
  const id = newId();
  assert.equal(await store.read(id), null);
  const first = await store.ensure(id, "/work/demo-shop");
  assert.equal(first.project, "demo-shop");
  assert.equal(first.revision, 0);
  assert.equal(first.batch, null);
  assert.equal((await store.ensure(id, "/work/other")).project, "demo-shop");
  assert.equal((await store.ensure(newId(), "/")).project, "project");
});

test("mutate without a board is refused", async () => {
  const result = await createStore().mutate(newId(), "x", [START], { children: [] });
  assert.equal(result.ok, false);
  assert.equal(result.board, null);
});

test("one bad op rejects the whole write and reports every error", async () => {
  const h = await setup([START]);
  const result = await h.rejects(
    [task("Paint the shed"), { op: "nope" }, { op: "task.evidence", data: { text: "x" } }, task("Bad", { priority: "P9" })],
    /ops\[1\] nope: 未知操作/,
  );
  assert.equal(result.errors.length, 3);
  assert.match(result.errors[1], /ops\[2\] task\.evidence: 需要 id/);
  assert.match(result.errors[2], /ops\[3\] task\.upsert: data 不合法：priority/);
  assert.deepEqual(result.created, []);
  // The failed write did not use up the id.
  assert.deepEqual((await h.apply([task("Paint the shed")])).created, ["T01"]);
});

test("ops in one write see each other's results", async () => {
  const h = await setup([START]);
  const result = await h.apply([
    task("Paint the shed"),
    { op: "task.evidence", id: "T01", data: { text: "primer bought", link: "https://example.com/1" } },
    { op: "milestone.upsert", data: { title: "Weekend", taskIds: ["T01"] } },
  ]);
  assert.deepEqual(result.created, ["T01", "M1"]);
  assert.equal(result.board.revision, 2);
  assert.equal(result.board.tasks[0].evidence[0].link, "https://example.com/1");
});

test("baseRevision must match the current revision", async () => {
  const h = await setup([START]);
  const stale = await h.mutate([task("Paint the shed")], [], 0);
  assert.equal(stale.ok, false);
  assert.match(stale.errors[0], /当前 revision 1，你给的是 0/);
  assert.equal((await h.board()).tasks.length, 0);
  assert.equal((await h.mutate([task("Paint the shed")], [], 1)).ok, true);
});

test("ops that need a running batch are refused before batch.start and after batch.finish", async () => {
  const gated: RawOp[] = [
    task("Paint the shed"),
    ask("Which paint?"),
    { op: "review.add", data: { question: "Which brush?", chosen: "wide", reason: "faster" } },
    { op: "batch.update", data: { goal: "x" } },
    { op: "batch.roll" },
    { op: "batch.finish", data: { outcome: "x" } },
    { op: "criterion.upsert", data: { text: "x" } },
    { op: "milestone.upsert", data: { title: "x" } },
    { op: "event.log", data: { text: "x" } },
  ];
  const h = await setup();
  for (const op of gated) await h.rejects([op], /没有进行中的批次/);
  await h.apply([START, { op: "batch.finish", data: { outcome: "nothing to do" } }]);
  for (const op of gated) await h.rejects([op], /没有进行中的批次/);
  await h.rejects([{ op: "batch.go" }], /只有规划中的批次能 batch\.go（当前 finished）/);
});

test("ops that target one item need an id that exists", async () => {
  const h = await setup([START]);
  const targeted: [RawOp, RegExp][] = [
    [{ op: "task.evidence", data: { text: "x" } }, /没有任务/],
    [{ op: "task.move_out", data: { to: "later", reason: "x" } }, /没有任务/],
    [{ op: "task.reviewed" }, /没有任务/],
    [{ op: "artifact.add", data: { name: "a", path: "/x" } }, /没有任务/],
    [{ op: "decision.close", data: { answer: "x" } }, /没有待决问题/],
    [{ op: "input.ack" }, /没有已送达的用户输入/],
    [{ op: "input.reply", data: { text: "x" } }, /没有已送达的用户输入/],
  ];
  for (const [op, unknown] of targeted) {
    await h.rejects([op], /需要 id/);
    await h.rejects([{ ...op, id: "Z9" }], unknown);
  }
  await h.rejects([{ op: "task.upsert", id: "T09", data: { title: "x" } }], /没有任务 T09/);
  await h.rejects([{ op: "criterion.upsert", id: "C9", data: { met: true } }], /没有验收标准 C9/);
  await h.rejects([{ op: "milestone.upsert", id: "M9", data: { status: "reached" } }], /没有里程碑 M9/);
  for (const op of ["decision.open", "review.add"]) {
    const base = op === "decision.open" ? ask("x").data : { question: "x", chosen: "y", reason: "z" };
    await h.rejects([{ op, data: { ...base, taskId: "T09" } }], /没有任务 T09/);
  }
  await h.rejects([{ op: "event.log", data: { text: "x", taskId: "T09" } }], /没有任务 T09/);
  await h.rejects([{ op: "milestone.upsert", data: { title: "x", taskIds: ["T09"] } }], /taskIds 里有看板上没有的任务：T09/);
});

test("batch.start numbers its criteria and milestones and waits for kickoff by default", async () => {
  const h = await setup();
  const { board, created } = await h.apply([
    {
      op: "batch.start",
      data: { title: "Autumn cleanup", scope: "demo shop", goal: "tidy", mission: "a calm shop", criteria: ["one", "two"], milestones: [{ title: "Half", target: "Friday" }] },
    },
  ]);
  assert.deepEqual(created, ["B1", "M1"]);
  assert.equal(board.batch!.status, "planning");
  assert.equal(board.batch!.goAt, undefined);
  assert.deepEqual(board.batch!.criteria.map((c) => c.id), ["C1", "C2"]);
  assert.equal(board.mission, "a calm shop");
  assert.ok(board.artifactDir!.startsWith(ARTIFACTS));
  await h.rejects([START], /批次 B1 还没收口/);
  await h.rejects([{ op: "batch.start", data: { title: " ", scope: "x" } }], /title/);
  assert.equal((await (await setup([START])).board()).batch!.status, "active");
});

test("batch.go waits for open asks unless assumeOpen turns them into reviews", async () => {
  const h = await setup([PLAN, ask("Which paint?"), ask("Which brush?")]);
  assert.equal((await h.board()).decisions[0].phase, "kickoff");
  await h.apply([{ op: "decision.close", id: "D1", data: { answer: "A", note: "from chat" } }]);
  await h.rejects([{ op: "batch.go" }], /还有开局问题没答复：D2。/);
  const { board } = await h.apply([{ op: "batch.go", data: { assumeOpen: true, note: "weather" } }]);
  assert.equal(board.batch!.status, "active");
  assert.ok(board.batch!.goAt);
  const [closed, assumed] = board.decisions;
  assert.equal(closed.mode, "ask");
  assert.equal(closed.verdict, "answered");
  assert.equal(assumed.mode, "review");
  assert.equal(assumed.status, "open");
  assert.equal(assumed.verdict, "assumed");
  assert.equal(assumed.chosen, "B：replace");
  assert.match(board.timeline.at(-1)!.text, /1 个未答复.*：weather/);
  await h.rejects([{ op: "batch.go" }], /当前 active/);
  assert.equal((await h.apply([ask("Later?")])).board.decisions.at(-1)!.phase, "run");
});

test("batch.finish is blocked by open tasks, open asks and unanswered input", async () => {
  const h = await setup([START, task("Paint the shed"), ask("Which paint?")]);
  await h.store.draftInput(h.id, { kind: "note", text: "mind the cat" });
  await h.store.takeDrafts(h.id);
  const finish = { op: "batch.finish", data: { outcome: "done" } };
  const result = await h.rejects([finish], /T01\(queued\)/);
  assert.match(result.errors.join("\n"), /D1/);
  assert.match(result.errors.join("\n"), /N1/);
  await h.rejects([{ op: "batch.finish", data: {} }], /outcome/);
  const { board, warnings } = await h.apply([
    { op: "task.upsert", id: "T01", data: { status: "done" } },
    { op: "decision.close", id: "D1", data: { answer: "A" } },
    { op: "input.ack", id: "N1" },
    finish,
  ]);
  assert.deepEqual(warnings, []);
  assert.equal(board.batch!.status, "finished");
  assert.equal(board.batch!.outcome, "done");
  assert.equal(board.batch!.finishNotes, undefined);
});

test("batch.finish passes with soft leftovers, which it warns about and records", async () => {
  const soft: RawOp[] = [
    START,
    task("Paint the shed", { status: "done" }),
    { op: "criterion.upsert", data: { text: "no drips" } },
    { op: "milestone.upsert", data: { title: "Weekend" } },
    { op: "milestone.upsert", data: { title: "Painted", taskIds: ["T01"] } },
    { op: "review.add", data: { question: "Which brush?", chosen: "wide", reason: "faster" } },
  ];
  const finish = (data = {}) => ({ op: "batch.finish", data: { outcome: "done", ...data } });
  const h = await setup(soft);
  const { board, warnings } = await h.apply([finish()], [child()]);
  assert.equal(warnings.length, 1);
  for (const part of [/C1 未达成/, /M1「Weekend」仍是未到/, /R1 用户还没复核/, /1 个子 agent 未归档/]) assert.match(warnings[0], part);
  // M2 is reported once, as "tasks finished but not marked", not a second time as pending.
  assert.equal(warnings[0].match(/里程碑 M2「/g)!.length, 1);
  assert.match(board.batch!.finishNotes!, /C1 未达成/);

  const acked = await (await setup(soft)).apply([finish({ acknowledgeWarnings: "drips are fine" })]);
  assert.deepEqual(acked.warnings, []);
  assert.equal(acked.board.batch!.finishNotes, "drips are fine");
});

test("batch.update changes the given fields, clears optional ones and logs once", async () => {
  const h = await setup([START]);
  const { board } = await h.apply([{ op: "batch.update", data: { goal: "tidy", scope: "whole shop", mission: "calm" } }]);
  assert.equal(board.batch!.goal, "tidy");
  assert.equal(board.batch!.scope, "whole shop");
  assert.equal(board.batch!.title, "Autumn cleanup");
  assert.equal(board.mission, "calm");
  assert.match(board.timeline.at(-1)!.text, /调整范围、目标、长期目标/);
  const cleared = (await h.apply([{ op: "batch.update", data: { goal: "", mission: "" } }])).board;
  assert.equal(cleared.batch!.goal, undefined);
  assert.equal(cleared.mission, undefined);
  const count = cleared.timeline.length;
  assert.equal((await h.apply([{ op: "batch.update", data: { scope: "whole shop" } }])).board.timeline.length, count);
});

test("switching a planning batch to stream mode starts it", async () => {
  const h = await setup([PLAN]);
  const { board } = await h.apply([{ op: "batch.update", data: { mode: "stream" } }]);
  assert.equal(board.batch!.mode, "stream");
  assert.equal(board.batch!.status, "active");
  assert.ok(board.batch!.goAt);
});

// Regression: an empty title was stored as a missing one, and the board file then failed to load.
test("required text cannot be cleared, so the board stays loadable", async () => {
  const h = await setup([START, task("Paint the shed"), { op: "milestone.upsert", data: { title: "Weekend" } }]);
  await h.rejects([{ op: "task.upsert", id: "T01", data: { title: "" } }], /title/);
  await h.rejects([{ op: "batch.update", data: { title: "" } }], /title/);
  await h.rejects([{ op: "batch.update", data: { scope: " " } }], /scope/);
  await h.rejects([{ op: "milestone.upsert", id: "M1", data: { title: "" } }], /title/);
  assert.equal((await createStore().read(h.id))!.tasks[0].title, "Paint the shed");
});

test("task.upsert creates with defaults and orders within a priority", async () => {
  const h = await setup([START]);
  await h.rejects([{ op: "task.upsert", data: { title: "x" } }], /title 和 data\.priority/);
  await h.rejects([{ op: "task.upsert", data: { priority: "P1" } }], /title 和 data\.priority/);
  const { board, created } = await h.apply([task("a"), task("b"), task("c", { priority: "P0" }), task("d", { order: 7 }), task("e")]);
  assert.deepEqual(created, ["T01", "T02", "T03", "T04", "T05"]);
  assert.deepEqual(board.tasks.map((t) => t.order), [1, 2, 1, 7, 8]);
  assert.ok(board.tasks.every((t) => t.status === "queued" && !t.addedAfterStart));
});

test("task.upsert updates fields, clears them with an empty string and stamps the summary", async () => {
  const h = await setup([START, task("Paint the shed", { next: "buy paint", blocker: "rain" })]);
  const id = "T01";
  await h.apply([{ op: "task.upsert", id, data: { next: "", summary: "half done", refs: ["#1"], stage: "implement" } }]);
  let t = await h.task(id);
  assert.equal(t.next, undefined);
  assert.equal(t.blocker, "rain");
  assert.deepEqual(t.refs, ["#1"]);
  assert.ok(t.summaryAt);
  const stamped = t.summaryAt;
  await h.apply([{ op: "task.upsert", id, data: { summary: "half done" } }]);
  assert.equal((await h.task(id)).summaryAt, stamped);
  await h.apply([{ op: "task.upsert", id, data: { summary: "" } }]);
  t = await h.task(id);
  assert.equal(t.summary, undefined);
  assert.equal(t.summaryAt, undefined);
  await h.rejects([{ op: "task.upsert", id, data: { summary: "x".repeat(4001) } }], /summary/);
});

test("task changes are logged, and only the ones the user cares about are important", async () => {
  const h = await setup([START, task("Paint the shed")]);
  const last = async (data: Record<string, unknown>) => (await h.apply([{ op: "task.upsert", id: "T01", data }])).board.timeline.at(-1)!;
  let e = await last({ status: "working" });
  assert.deepEqual([e.kind, e.important, e.taskId], ["status", false, "T01"]);
  e = await last({ status: "waiting_external", blocker: "delivery" });
  assert.equal(e.important, true);
  assert.match(e.text, /等外部：delivery/);
  e = await last({ stage: "verify" });
  assert.deepEqual([e.kind, e.important], ["stage", false]);
  e = await last({ priority: "P0" });
  assert.match(e.text, /P1 → P0/);
  assert.equal(e.important, true);
  const count = (await h.board()).timeline.length;
  await h.apply([{ op: "task.upsert", id: "T01", data: { priority: "P0", stage: "verify", next: "look" } }]);
  assert.equal((await h.board()).timeline.length, count);
});

test("task.move_out needs a target and a reason, and upsert cannot fake it", async () => {
  const h = await setup([START, task("a"), task("b")]);
  await h.rejects([{ op: "task.move_out", id: "T01", data: { to: "later" } }], /reason/);
  await h.rejects([{ op: "task.move_out", id: "T01", data: { to: "elsewhere", reason: "x" } }], /to/);
  await h.rejects([{ op: "task.upsert", id: "T01", data: { status: "moved_out" } }], /移出请用 task\.move_out/);
  const { board } = await h.apply([
    { op: "task.move_out", id: "T01", data: { to: "later", reason: "winter" } },
    { op: "task.move_out", id: "T02", data: { to: "drop", reason: "sold" } },
  ]);
  assert.deepEqual(board.tasks.map((t) => t.status), ["moved_out", "dropped"]);
  assert.deepEqual(board.tasks[0].moveOut, { to: "later", reason: "winter" });
});

// Regression: a reopened task kept showing the old move-out reason and could be moved out without a new one.
test("reopening a moved-out task forgets where it had gone", async () => {
  const h = await setup([START, task("a"), { op: "task.move_out", id: "T01", data: { to: "later", reason: "winter" } }]);
  await h.apply([{ op: "task.upsert", id: "T01", data: { next: "wait" } }]);
  assert.ok((await h.task("T01")).moveOut);
  await h.apply([{ op: "task.upsert", id: "T01", data: { status: "queued" } }]);
  assert.equal((await h.task("T01")).moveOut, undefined);
  await h.rejects([{ op: "task.upsert", id: "T01", data: { status: "moved_out" } }], /task\.move_out/);
});

test("decision.open validates its recommendation and options", async () => {
  const h = await setup([START]);
  await h.rejects([ask("x", { recommend: "Z" })], /recommend 必须是某个选项的 key/);
  await h.rejects([ask("x", { options: [] })], /options/);
  const { board, created } = await h.apply([ask("Which paint? It matters.", { blocking: true })]);
  assert.deepEqual(created, ["D1"]);
  assert.deepEqual([board.decisions[0].mode, board.decisions[0].blocking], ["ask", true]);
  assert.match(board.timeline.at(-1)!.text, /「Which paint\?」/);
});

test("closing a review records it as corrected", async () => {
  const h = await setup([START, { op: "review.add", data: { question: "Which brush?", chosen: "wide", reason: "faster", impact: "one day" } }]);
  assert.deepEqual([(await h.board()).decisions[0].id, (await h.board()).decisions[0].mode], ["R1", "review"]);
  const { board } = await h.apply([{ op: "decision.close", id: "R1", data: { answer: "narrow" } }]);
  assert.deepEqual([board.decisions[0].status, board.decisions[0].verdict, board.decisions[0].answer], ["closed", "corrected", "narrow"]);
});

test("inputs can be acknowledged or answered once they were sent", async () => {
  const h = await setup([START]);
  await h.store.draftInput(h.id, { kind: "note", text: "a" });
  await h.rejects([{ op: "input.ack", id: "N1" }], /没有已送达/);
  await h.store.draftInput(h.id, { kind: "explain", text: "b" });
  await h.store.takeDrafts(h.id);
  const { board } = await h.apply([{ op: "input.ack", id: "N1" }, { op: "input.reply", id: "N2", data: { text: "because" } }]);
  assert.deepEqual(board.inputs.map((i) => [i.status, i.reply]), [["acked", undefined], ["replied", "because"]]);
  assert.ok(board.inputs.every((i) => i.doneAt));
});

test("criteria can be added, met with evidence and reopened", async () => {
  const h = await setup([START]);
  await h.rejects([{ op: "criterion.upsert", data: { met: true } }], /需要 data\.text/);
  await h.apply([{ op: "criterion.upsert", data: { text: "no drips" } }]);
  let c = (await h.apply([{ op: "criterion.upsert", id: "C1", data: { met: true, evidence: "photo" } }])).board.batch!.criteria[0];
  assert.deepEqual([c.met, c.evidence, Boolean(c.metAt)], [true, "photo", true]);
  c = (await h.apply([{ op: "criterion.upsert", id: "C1", data: { met: false, evidence: "", text: "no runs" } }])).board.batch!.criteria[0];
  assert.deepEqual([c.met, c.evidence, c.metAt, c.text], [false, undefined, undefined, "no runs"]);
});

test("milestones can be added, linked and marked", async () => {
  const h = await setup([START, task("a")]);
  await h.rejects([{ op: "milestone.upsert", data: { target: "Friday" } }], /需要 data\.title/);
  await h.apply([{ op: "milestone.upsert", data: { title: "Half" } }]);
  let m = (await h.apply([{ op: "milestone.upsert", id: "M1", data: { taskIds: ["T01"], status: "reached", note: "early" } }])).board.batch!.milestones[0];
  assert.deepEqual([m.taskIds, m.status, m.note, Boolean(m.reachedAt)], [["T01"], "reached", "early", true]);
  m = (await h.apply([{ op: "milestone.upsert", id: "M1", data: { status: "missed" } }])).board.batch!.milestones[0];
  assert.deepEqual([m.status, m.reachedAt], ["missed", undefined]);
});

test("event.log accepts only its own kinds", async () => {
  const h = await setup([START]);
  await h.rejects([{ op: "event.log", data: { text: "x", kind: "status" } }], /kind/);
  const { board } = await h.apply([{ op: "event.log", data: { text: "a" } }, { op: "event.log", data: { text: "b", kind: "risk" } }]);
  assert.deepEqual(board.timeline.slice(-2).map((e) => [e.kind, e.important]), [["note", true], ["risk", true]]);
});

test("artifact.add registers a file so it can be read", async () => {
  const h = await setup([START, task("a")]);
  await h.rejects([{ op: "artifact.add", id: "T01", data: { name: "x" } }], /path/);
  await h.apply([{ op: "artifact.add", id: "T01", data: { name: "board", path: boardFile(h.id) } }]);
  assert.equal((await h.store.readArtifact(h.id, boardFile(h.id))).text, await readFile(boardFile(h.id), "utf8"));
});

test("the timeline keeps the newest 2000 entries", async () => {
  const h = await setup([START]);
  const { board } = await h.apply(Array.from({ length: 2100 }, (_, i) => ({ op: "event.log", data: { text: `e${i}` } })));
  assert.equal(board.timeline.length, 2000);
  assert.equal(board.timeline.at(-1)!.text, "e2099");
});

test("every write leaves an event with its revision", async () => {
  const h = await setup([START, task("a")]);
  await h.rejects([{ op: "nope" }], /未知操作/);
  const events = await readEvents(h.id);
  assert.deepEqual(events.map((e) => [e.rev, e.event.type]), [[0, "create"], [1, "mutate"]]);
  assert.equal(events[1].event.ops.length, 2);
});

test("a board touched by every op loads back unchanged", async () => {
  const h = await setup([PLAN, ask("Which paint?")]);
  await h.store.draftInput(h.id, { kind: "note", text: "a" });
  await h.store.draftInput(h.id, { kind: "note", text: "b" });
  await h.store.takeDrafts(h.id);
  const ops: RawOp[] = [
    { op: "batch.go", data: { assumeOpen: true } },
    { op: "batch.update", data: { goal: "tidy" } },
    task("a", { status: "done", kind: "implement", stage: "verify", summary: "ok" }),
    task("b"),
    { op: "task.evidence", id: "T01", data: { text: "photo" } },
    { op: "task.reviewed", id: "T01" },
    { op: "task.move_out", id: "T02", data: { to: "console", reason: "big" } },
    ask("Which brush?", { taskId: "T01" }),
    { op: "decision.close", id: "D2", data: { answer: "A" } },
    { op: "review.add", data: { question: "q", chosen: "c", reason: "r" } },
    { op: "input.ack", id: "N1" },
    { op: "input.reply", id: "N2", data: { text: "ok" } },
    { op: "artifact.add", id: "T01", data: { name: "x", path: "/x" } },
    { op: "criterion.upsert", data: { text: "c" } },
    { op: "milestone.upsert", data: { title: "m" } },
    { op: "event.log", data: { text: "x" } },
    { op: "batch.finish", data: { outcome: "done" } },
    STREAM,
    { op: "batch.roll", data: { outcome: "short week" } },
  ];
  assert.deepEqual([...new Set([...ops, ask("x")].map((o) => o.op))].sort(), [...OP_NAMES].sort(), "cover every op here");
  const { board } = await h.apply(ops);
  assert.deepEqual(await createStore().read(h.id), JSON.parse(JSON.stringify(board)));
  assert.equal((await h.store.readArchived(h.id, "B1"))!.batch.outcome, "done");
  assert.equal((await h.store.readArchived(h.id, "B2"))!.batch.outcome, "short week");
});
