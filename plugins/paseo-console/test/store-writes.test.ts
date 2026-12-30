// Writes from the user and from sub-agents, artifacts, concurrency and loading from disk.
import assert from "node:assert/strict";
import fsPromises, { mkdir, readFile, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { createStore } from "../server/store";
import { ARTIFACTS, boardFile, newId, readDisk, setup, START, task } from "./helpers";

test("drafts can be written, discarded and taken once", async () => {
  const h = await setup([START, task("a")]);
  assert.equal(await h.store.draftInput(h.id, { kind: "note", text: "a" }), "N1");
  assert.equal(await h.store.draftInput(h.id, { kind: "explain", taskId: "T01", text: "b" }), "N2");
  assert.equal(await h.store.draftInput(h.id, { kind: "note", text: "c" }), "N3");
  assert.equal(await h.store.discardInput(h.id, "N3"), true);
  assert.equal(await h.store.discardInput(h.id, "N3"), false);
  const taken = await h.store.takeDrafts(h.id);
  assert.deepEqual(taken.map((i) => [i.id, i.status]), [["N1", "sent"], ["N2", "sent"]]);
  const event = (await h.board()).timeline.at(-1)!;
  assert.deepEqual([event.by, event.text], ["user", "你发来 2 条：批注 1，请解释 1"]);
  assert.deepEqual(await h.store.takeDrafts(h.id), []);
  assert.equal(await h.store.discardInput(h.id, "N1"), false, "a sent input cannot be discarded");
  assert.equal(await h.store.draftInput(h.id, { kind: "note", text: "d" }), "N4", "ids are not reused");
});

test("returnDrafts makes undelivered inputs sendable again but leaves handled ones alone", async () => {
  const h = await setup([START]);
  await h.store.draftInput(h.id, { kind: "note", text: "a" });
  await h.store.draftInput(h.id, { kind: "note", text: "b" });
  const taken = await h.store.takeDrafts(h.id);
  await h.apply([{ op: "input.ack", id: "N1" }]);
  await h.store.returnDrafts(h.id, taken);
  const board = await h.board();
  assert.deepEqual(board.inputs.map((i) => i.status), ["acked", "draft"]);
  assert.ok(!board.timeline.some((e) => e.kind === "input"));
  assert.deepEqual((await h.store.takeDrafts(h.id)).map((i) => i.id), ["N2"]);
});

test("an unknown input kind is refused and nothing is written", async () => {
  const h = await setup([START]);
  await assert.rejects(h.store.draftInput(h.id, { kind: "shout" as never, text: "x" }), /bad kind/);
  assert.equal((await h.board()).inputs.length, 0);
});

test("setPriority changes the task and drafts a note for the console", async () => {
  const h = await setup([START, task("a")]);
  assert.equal(await h.store.setPriority(h.id, "T01", "P0"), true);
  const board = await h.board();
  assert.equal(board.tasks[0].priority, "P0");
  assert.deepEqual([board.inputs[0].kind, board.inputs[0].status, board.inputs[0].taskId], ["priority", "draft", "T01"]);
  assert.match(board.inputs[0].text, /P1 调为 P0/);
  assert.equal(await h.store.setPriority(h.id, "T01", "P0"), false);
  assert.equal(await h.store.setPriority(h.id, "T09", "P0"), false);
  assert.equal((await h.board()).inputs.length, 1);
});

test("confirmReview closes an open review only", async () => {
  const h = await setup([START, { op: "review.add", data: { question: "q", chosen: "c", reason: "r" } }]);
  await h.apply([{ op: "decision.open", data: { question: "q", options: [{ key: "A", label: "a" }], recommend: "A" } }]);
  assert.equal(await h.store.confirmReview(h.id, "D1"), false);
  assert.equal(await h.store.confirmReview(h.id, "R1"), true);
  const decision = (await h.board()).decisions[0];
  assert.deepEqual([decision.status, decision.verdict], ["closed", "confirmed"]);
  assert.equal(await h.store.confirmReview(h.id, "R1"), false);
});

test("setChatAsk never moves the revision, so it cannot make a console write conflict", async () => {
  const h = await setup([START]);
  const { revision } = await h.board();
  await h.store.setChatAsk(h.id, { at: "2031-01-01T00:00:00.000Z", text: "Ship it?" });
  assert.equal((await readDisk(h.id)).chatAsk.text, "Ship it?");
  let changes = 0;
  h.store.onChange(() => (changes += 1));
  await h.store.setChatAsk(h.id, { at: "2031-01-02T00:00:00.000Z", text: "Ship it?" });
  assert.equal(changes, 0, "the same question is not written twice");
  await h.store.setChatAsk(h.id, null);
  await h.store.setChatAsk(h.id, null);
  assert.equal(changes, 1);
  assert.equal((await h.board()).chatAsk, null);
  assert.equal((await h.board()).revision, revision);
  assert.equal((await h.mutate([task("a")], [], revision)).ok, true);
  await h.store.setChatAsk(newId(), null);
});

test("a report reaches its task and stays unreviewed until the console writes to it", async () => {
  const h = await setup([START, task("a")]);
  await new Promise((resolve) => setTimeout(resolve, 5));
  await h.store.addReport(h.id, "T01", "worker", "halfway");
  let t = await h.task("T01");
  assert.deepEqual([t.reports[0].by, t.reports[0].text], ["worker", "halfway"]);
  assert.ok(t.reports[0].at > t.reviewedAt);
  await h.apply([{ op: "task.reviewed", id: "T01" }]);
  t = await h.task("T01");
  assert.ok(t.reports[0].at <= t.reviewedAt);
  await assert.rejects(h.store.addReport(h.id, "T09", "worker", "x"), /没有任务 T09/);
  await assert.rejects(h.store.addReport(newId(), "T01", "worker", "x"), /没有任务/);
});

test("an artifact is saved outside the repository and registered on the task", async () => {
  const h = await setup([START, task("a")]);
  const path = await h.store.addArtifact(h.id, "T01", "worker", "plan.md", "é");
  assert.equal(path, join((await h.board()).artifactDir!, "plan.md"));
  assert.equal(await readFile(path, "utf8"), "é");
  assert.equal((await h.task("T01")).artifacts[0].bytes, 2);
  await h.store.addArtifact(h.id, "T01", "worker", "plan.md", "second");
  const t = await h.task("T01");
  assert.equal(t.artifacts.length, 1, "resubmitting replaces the entry");
  assert.equal(t.reports.length, 2);
  assert.equal((await h.store.readArtifact(h.id, path)).text, "second");
  await assert.rejects(h.store.addArtifact(h.id, "T09", "worker", "x", "x"), /没有任务 T09/);
});

// Regression: both tasks wrote <batch>/plan.md, so the second worker replaced the first one's file.
test("two tasks submitting the same file name keep both files", async () => {
  const h = await setup([START, task("a"), task("b")]);
  const one = await h.store.addArtifact(h.id, "T01", "worker", "plan.md", "one");
  const two = await h.store.addArtifact(h.id, "T02", "worker", "plan.md", "two");
  assert.notEqual(one, two);
  assert.equal(await h.store.addArtifact(h.id, "T02", "worker", "plan.md", "two again"), two);
  assert.equal((await h.store.readArtifact(h.id, one)).text, "one");
  assert.equal((await h.store.readArtifact(h.id, two)).text, "two again");
  assert.deepEqual((await h.board()).tasks.map((t) => t.artifacts.map((a) => a.name)), [["plan.md"], ["plan.md"]]);
});

test("artifact names cannot leave the batch directory", async () => {
  const h = await setup([START, task("a")]);
  const dir = (await h.board()).artifactDir!;
  for (const name of ["../../escape.md", "/etc/escape", "..", ".hidden", "a/b\\c.md", "...", "x".repeat(300)]) {
    const path = await h.store.addArtifact(h.id, "T01", "worker", name, "x");
    assert.equal(dirname(path), dir, name);
    assert.doesNotMatch(path.slice(dir.length + 1), /^\.|[\\/]/);
  }
});

test("readArtifact serves registered files and the batch directory, nothing else", async () => {
  const h = await setup([START, task("a")]);
  const dir = (await h.board()).artifactDir!;
  await h.store.addArtifact(h.id, "T01", "worker", "plan.md", "x");
  await writeFile(join(dir, "loose.md"), "loose");
  assert.equal((await h.store.readArtifact(h.id, join(dir, "loose.md"))).text, "loose");
  const sibling = `${dir}-other`;
  await mkdir(sibling, { recursive: true });
  await writeFile(join(sibling, "x.md"), "x");
  for (const path of [boardFile(h.id), join(sibling, "x.md"), `${dir}/../${sibling.slice(ARTIFACTS.length)}/x.md`, `${dir}/../../../../state`, dir, "plan.md"]) {
    await assert.rejects(h.store.readArtifact(h.id, path), /只能读取看板登记过的产物/, path);
  }
  await assert.rejects(h.store.readArtifact(newId(), join(dir, "plan.md")), /只能读取/);
});

test("readArtifact cuts files after 256 KB and says so", async () => {
  const h = await setup([START, task("a")]);
  const limit = 256 * 1024;
  const exact = await h.store.addArtifact(h.id, "T01", "worker", "exact.txt", "a".repeat(limit));
  const over = await h.store.addArtifact(h.id, "T01", "worker", "over.txt", "a".repeat(limit + 1));
  assert.equal((await h.store.readArtifact(h.id, exact)).truncated, false);
  const cut = await h.store.readArtifact(h.id, over);
  assert.deepEqual([cut.truncated, cut.text.length], [true, limit]);
});

test("an artifact needs a batch, because the batch owns the directory", async () => {
  const h = await setup();
  await assert.rejects(h.store.addArtifact(h.id, "T01", "worker", "x", "x"));
});

test("concurrent writes to one console are applied one after another", async () => {
  const h = await setup([START, task("a")]);
  const { revision } = await h.board();
  await Promise.all(
    Array.from({ length: 30 }, (_, i) =>
      i % 3 === 0
        ? h.apply([task(`t${i}`)])
        : i % 3 === 1
          ? h.store.addReport(h.id, "T01", "worker", `r${i}`)
          : h.store.draftInput(h.id, { kind: "note", text: `n${i}` }),
    ),
  );
  const disk = await readDisk(h.id);
  assert.equal(disk.revision, revision + 30);
  assert.equal(disk.tasks.length, 11);
  assert.equal(new Set(disk.tasks.map((t: { id: string }) => t.id)).size, 11);
  assert.equal(disk.tasks[0].reports.length, 10);
  assert.equal(disk.inputs.length, 10);
});

test("with the same baseRevision only the first of two writes wins, and a failure does not block the queue", async () => {
  const h = await setup([START]);
  const results = await Promise.all([h.mutate([task("a")], [], 1), h.mutate([task("b")], [], 1)]);
  assert.deepEqual(results.map((r) => r.ok), [true, false]);
  const failed = h.store.addReport(h.id, "T09", "worker", "x");
  const after = h.apply([task("c")]);
  await assert.rejects(failed);
  assert.equal((await after).board.tasks.length, 2);
});

// Regression: a slow first read overwrote the cache with the board from before a finished write.
test("a read that started before a write does not bring the old board back", async (t) => {
  const { id } = await setup([START]);
  const store = createStore();
  const original = fsPromises.readFile;
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let first = true;
  fsPromises.readFile = (async (...args: Parameters<typeof original>) => {
    const slow = first;
    first = false;
    const content = await original(...args);
    if (slow) await held;
    return content;
  }) as typeof original;
  syncBuiltinESMExports();
  t.after(() => {
    fsPromises.readFile = original;
    syncBuiltinESMExports();
  });
  const slowRead = store.read(id);
  await store.mutate(id, id, [task("a")], { children: [] });
  release();
  assert.equal((await slowRead)!.tasks.length, 1);
  assert.equal((await store.read(id))!.tasks.length, 1);
});

test("a fresh store loads what the last one wrote and knows its consoles", async () => {
  const h = await setup([START, task("a")]);
  const fresh = createStore();
  await fresh.ready;
  assert.ok(fresh.knownConsoles().has(h.id));
  assert.deepEqual(await fresh.read(h.id), JSON.parse(JSON.stringify(await h.board())));
  const next = await fresh.mutate(h.id, h.id, [task("b")], { children: [] });
  assert.deepEqual(next.created, ["T02"]);
});

test("a board file from before newer fields existed still loads", async () => {
  const h = await setup([START, task("a")]);
  const old = await readDisk(h.id);
  for (const key of ["timeline", "pastBatches", "mission", "chatAsk"]) delete old[key];
  for (const key of ["mode", "criteria", "milestones"]) delete old.batch[key];
  for (const key of ["refs", "evidence", "reports", "artifacts", "addedAfterStart"]) delete old.tasks[0][key];
  old.counters = { task: 1, decision: 0, input: 0, batch: 1 };
  await writeFile(boardFile(h.id), JSON.stringify(old));
  const loaded = (await createStore().read(h.id))!;
  assert.equal(loaded.batch!.mode, "batch");
  assert.deepEqual(loaded.tasks[0].evidence, []);
  assert.equal(loaded.counters.review, 0);
});

test("a damaged board file is an error, not an empty board", async () => {
  const h = await setup([START]);
  await writeFile(boardFile(h.id), "{");
  const store = createStore();
  await assert.rejects(store.read(h.id));
  await assert.rejects(store.ensure(h.id, "/work/demo-shop"));
  assert.equal(await readFile(boardFile(h.id), "utf8"), "{");
});

test("ids that could leave the state directory are refused", async () => {
  const store = createStore();
  for (const id of ["../x", "a/b", "", ".", "a b"]) {
    await assert.rejects(store.read(id), /Invalid console id/, id);
    await assert.rejects(store.ensure(id, "/work"), /Invalid console id/, id);
  }
  await assert.rejects(store.readArchived(newId(), "../board"), /Invalid batch id/);
  await assert.rejects(store.draftInput(newId(), { kind: "note", text: "x" }), /还没有看板/);
});

test("listeners hear about their console until they unsubscribe", async () => {
  const h = await setup();
  const heard: string[] = [];
  const stop = h.store.onChange((id) => heard.push(id));
  await h.apply([START]);
  await h.rejects([{ op: "nope" }], /未知操作/);
  assert.deepEqual(heard, [h.id]);
  stop();
  await h.apply([task("a")]);
  assert.equal(heard.length, 1);
});
