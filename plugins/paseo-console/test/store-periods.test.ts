// Batch hand-over, stream periods and the archives they leave. The clock is faked; dates are local
// time because a period ends at local Monday 00:00.
import assert from "node:assert/strict";
import { mock, test, type TestContext } from "node:test";
import { deriveAttention } from "../shared/attention";
import { createStore } from "../server/store";
import { ask, child, PLAN, setup, START, STREAM, task } from "./helpers";

const WEDNESDAY = new Date(2031, 0, 8, 10).getTime();
const MONDAY = new Date(2031, 0, 13).getTime();
const TUESDAY = new Date(2031, 0, 14, 9).getTime();

function clock(t: TestContext, at: number) {
  mock.timers.enable({ apis: ["Date"], now: at });
  t.after(() => mock.timers.reset());
  return (next: number) => mock.timers.setTime(next);
}

test("starting the next batch archives the finished one and starts clean", async () => {
  const h = await setup([START, task("a", { status: "done" }), task("b"), { op: "task.move_out", id: "T02", data: { to: "later", reason: "x" } }, ask("q")]);
  await h.store.draftInput(h.id, { kind: "note", text: "for whichever batch" });
  await h.store.draftInput(h.id, { kind: "note", taskId: "T01", text: "about T01" });
  await h.apply([{ op: "decision.close", id: "D1", data: { answer: "A" } }, { op: "batch.finish", data: { outcome: "done" } }]);
  assert.equal(await h.store.readArchived(h.id, "B1"), null);
  const { board, created } = await h.apply([START, task("c"), ask("q2")]);
  assert.deepEqual(created, ["B2", "T03", "D2"]);
  assert.deepEqual(board.pastBatches.map((b) => [b.id, b.done, b.total, b.outcome]), [["B1", 1, 2, "done"]]);
  assert.deepEqual(board.inputs.map((i) => i.text), ["for whichever batch"]);
  assert.match(board.artifactDir!, /B2-/);
  const archive = (await createStore().readArchived(h.id, "B1"))!;
  assert.deepEqual(archive.tasks.map((t) => t.id), ["T01", "T02"]);
  assert.equal(archive.decisions.length, 1);
  assert.deepEqual(archive.inputs, []);
  assert.ok(archive.timeline.length > 0);
  assert.equal(await h.store.readArchived(h.id, "B9"), null);
});

// Regression: review ids restart at R1, so an unsent correction for the old R1 landed on the new one.
test("an unsent correction does not attach to the next batch's review of the same id", async () => {
  const review = { op: "review.add", data: { question: "q", chosen: "c", reason: "r" } };
  const h = await setup([START, review]);
  await h.store.draftInput(h.id, { kind: "correct", decisionId: "R1", text: "no, the other one" });
  const { board } = await h.apply([{ op: "batch.finish", data: { outcome: "done" } }, START, review]);
  assert.deepEqual(deriveAttention(board).reviews.map((d) => d.id), ["R1"]);
});

test("a task added more than ten minutes into a batch is marked as added later", async (t) => {
  const set = clock(t, WEDNESDAY);
  const h = await setup([START, task("a")]);
  set(WEDNESDAY + 11 * 60_000);
  const { board } = await h.apply([task("b")]);
  assert.deepEqual(board.tasks.map((x) => x.addedAfterStart), [false, true]);
  assert.equal(board.timeline.at(-1)!.important, true);
});

test("a stream starts active, never marks tasks as late, and rolls only in stream mode", async (t) => {
  const set = clock(t, WEDNESDAY);
  const h = await setup([STREAM, task("a")]);
  assert.equal((await h.board()).batch!.status, "active");
  set(WEDNESDAY + 60 * 60_000);
  assert.equal((await h.apply([task("b")])).board.tasks[1].addedAfterStart, false);
  await (await setup([START])).rejects([{ op: "batch.roll" }], /只有流水模式能 batch\.roll/);
  await (await setup([PLAN])).rejects([{ op: "batch.roll" }], /只有流水模式/);
});

test("batch.roll closes the period and carries unfinished work over", async () => {
  const h = await setup([
    STREAM,
    task("finished", { status: "done" }),
    task("finished, worker still open", { status: "done" }),
    task("unfinished", { status: "working" }),
    { op: "milestone.upsert", data: { title: "Later", taskIds: ["T01", "T03"] } },
    { op: "milestone.upsert", data: { title: "Reached", status: "reached" } },
    ask("open question"),
    ask("settled, finished task", { taskId: "T01" }),
    ask("settled, unfinished task", { taskId: "T03" }),
    { op: "decision.close", id: "D2", data: { answer: "A" } },
    { op: "decision.close", id: "D3", data: { answer: "A" } },
    { op: "event.log", data: { text: "shipped", kind: "release" } },
  ]);
  await h.store.draftInput(h.id, { kind: "note", taskId: "T01", text: "handled" });
  await h.store.draftInput(h.id, { kind: "note", text: "pending" });
  await h.store.takeDrafts(h.id);
  await h.apply([{ op: "input.ack", id: "N1" }]);
  await h.store.draftInput(h.id, { kind: "note", text: "draft" });

  const { board, created } = await h.apply([{ op: "batch.roll" }], [child({ taskId: "T02" })]);
  assert.deepEqual(created, ["B2"]);
  assert.deepEqual(board.tasks.map((x) => [x.id, x.carriedFrom]), [["T02", undefined], ["T03", "B1"]]);
  assert.deepEqual(board.decisions.map((d) => d.id), ["D1", "D3"]);
  assert.deepEqual(board.inputs.map((i) => i.id), ["N2", "N3"]);
  assert.deepEqual(board.batch!.milestones.map((m) => [m.id, m.taskIds]), [["M1", ["T03"]]]);
  assert.deepEqual([board.batch!.id, board.batch!.mode, board.batch!.status], ["B2", "stream", "active"]);
  assert.equal(board.timeline.length, 1);
  assert.equal(board.pastBatches[0].outcome, "完成 2 项，发布 1 次，1 项带入下一周期");
  const archive = (await h.store.readArchived(h.id, "B1"))!;
  assert.equal(archive.tasks.length, 3);
  assert.deepEqual(archive.inputs.map((i) => i.id), ["N1", "N2"]);
  assert.equal((await h.apply([task("new")])).created[0], "T04");
});

test("batch.roll records the console's own outcome when given", async () => {
  const h = await setup([STREAM]);
  assert.equal((await h.apply([{ op: "batch.roll", data: { outcome: "quiet week" } }])).board.pastBatches[0].outcome, "quiet week");
});

test("the first write of a new week rolls the period at Monday 00:00", async (t) => {
  const set = clock(t, WEDNESDAY);
  const h = await setup([STREAM, task("done", { status: "done" }), task("open")]);
  set(MONDAY - 1);
  assert.equal((await h.apply([{ op: "task.reviewed", id: "T02" }])).board.batch!.id, "B1");
  set(TUESDAY);
  // A rejected write must not roll either.
  await h.rejects([{ op: "nope" }], /未知操作/);
  assert.equal(await h.store.readArchived(h.id, "B1"), null);
  const { board, created } = await h.apply([task("new")]);
  assert.deepEqual(created, ["B2", "T03"]);
  assert.deepEqual(board.tasks.map((x) => x.id), ["T02", "T03"]);
  assert.equal(board.batch!.startedAt, new Date(MONDAY).toISOString());
  assert.equal(board.pastBatches[0].finishedAt, new Date(MONDAY).toISOString());
  assert.equal((await h.apply([{ op: "task.reviewed", id: "T02" }])).board.batch!.id, "B2");
});

test("batch mode never rolls by itself", async (t) => {
  const set = clock(t, WEDNESDAY);
  const h = await setup([START, task("a")]);
  set(TUESDAY);
  assert.equal((await h.apply([{ op: "task.reviewed", id: "T01" }])).board.batch!.id, "B1");
});

// Regression: ops of the write that triggered the roll also changed the archived copy.
test("the archive keeps the period as it ended, not what the rolling write did next", async (t) => {
  const set = clock(t, WEDNESDAY);
  const h = await setup([STREAM, task("open"), ask("q", { taskId: "T01" })]);
  set(TUESDAY);
  await h.apply([
    { op: "task.evidence", id: "T01", data: { text: "this week" } },
    { op: "decision.close", id: "D1", data: { answer: "A" } },
  ]);
  const archive = (await h.store.readArchived(h.id, "B1"))!;
  assert.deepEqual(archive.tasks[0].evidence, []);
  assert.equal(archive.decisions[0].status, "open");
  const board = await h.board();
  assert.equal(board.tasks[0].evidence.length, 1);
  assert.equal(board.decisions[0].status, "closed");
});

// Regression: the automatic roll ran first, so the outcome was written on an empty new period.
test("closing an overdue period by hand puts the outcome on that period", async (t) => {
  const set = clock(t, WEDNESDAY);
  const rolled = await setup([STREAM, task("a", { status: "done" })]);
  const finished = await setup([STREAM, task("a", { status: "done" })]);
  set(TUESDAY);
  const roll = await rolled.apply([{ op: "batch.roll", data: { outcome: "good week" } }]);
  assert.deepEqual(roll.board.pastBatches.map((b) => [b.id, b.outcome, b.done]), [["B1", "good week", 1]]);
  assert.equal(roll.board.batch!.id, "B2");
  const finish = await finished.apply([{ op: "batch.finish", data: { outcome: "stream over" } }]);
  assert.deepEqual([finish.board.batch!.id, finish.board.batch!.outcome, finish.board.tasks.length], ["B1", "stream over", 1]);
});
