// server/facts.ts, server/render.ts and the agent tools in server/tools.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentToolDefinition } from "@getpaseo/plugin/server";
import { listChildren, toChildFact } from "../server/facts";
import { renderBoard } from "../server/render";
import { createStore, OP_NAMES } from "../server/store";
import { consoleTools, workerTool } from "../server/tools";
import { PARENT_LABEL } from "../shared/model";
import { fakePaseo } from "./fakes";
import { ask, board, child, newId, PLAN, setup, START, STREAM, task, taskOf } from "./helpers";

const snapshot = (id: string, data = {}) => ({ id, title: "w", provider: "demo", status: "idle", labels: {}, updatedAt: "2021-01-01T00:00:00.000Z", ...data });

test("toChildFact maps labels and optional fields", () => {
  assert.deepEqual(
    toChildFact(snapshot("a", { labels: { "paseo-console.task": "T01", "paseo-console.role": "planner", role: "other" }, attentionReason: "permission", archivedAt: "x", workspaceId: "w1" })),
    child({ agentId: "a", title: "w", role: "planner", attention: "permission", archived: true, workspaceId: "w1" }),
  );
  const bare = toChildFact(snapshot("b", { labels: { role: "qa" } }));
  assert.deepEqual([bare.role, bare.taskId, bare.attention, bare.archived, bare.workspaceId], ["qa", null, null, false, null]);
});

test("listChildren asks for this console's sub-agents, archived ones included, and follows pages", async () => {
  const requests: any[] = [];
  const pages = [
    { ids: ["a", "b"], pageInfo: { hasMore: true, nextCursor: "c1" } },
    { ids: ["c"], pageInfo: { hasMore: false, nextCursor: "c2" } },
  ];
  const paseo = {
    agents: {
      async list(request: any) {
        requests.push(request);
        const page = pages[requests.length - 1];
        return { entries: page.ids.map((id) => ({ agent: snapshot(id) })), pageInfo: page.pageInfo };
      },
    },
  };
  assert.deepEqual((await listChildren(paseo as never, "console-x")).map((c) => c.agentId), ["a", "b", "c"]);
  assert.deepEqual(requests[0].filter, { labels: { [PARENT_LABEL]: "console-x" }, includeArchived: true, includeBackground: true });
  assert.deepEqual(requests.map((r) => r.page.cursor), [undefined, "c1"]);
});

test("listChildren stops after five pages even if the host keeps offering more", async () => {
  let calls = 0;
  const paseo = { agents: { list: async () => ({ entries: [{ agent: snapshot(`a${(calls += 1)}`) }], pageInfo: { hasMore: true, nextCursor: "again" } }) } };
  assert.equal((await listChildren(paseo as never, "console-x")).length, 5);
  assert.equal(calls, 5);
});

test("render: an empty board explains how to start", () => {
  const text = renderBoard(board({ batch: null, mission: "calm" }), [], "board");
  assert.match(text, /revision 1 · 项目 demo-shop/);
  assert.match(text, /长期目标：calm/);
  assert.match(text, /batch\.start/);
  assert.doesNotMatch(text, /## /);
});

test("render: the batch view shows goals, decisions, drift, tasks and sub-agents", async () => {
  const h = await setup([
    { ...PLAN, data: { ...PLAN.data, criteria: ["no drips", "dry"], milestones: [{ title: "Half", target: "Friday" }] } },
    { op: "criterion.upsert", id: "C1", data: { met: true, evidence: "photo" } },
    ask("Which paint?", { blocking: true }),
    { op: "review.add", data: { question: "Which brush?", chosen: "wide", reason: "faster" } },
    task("low", { priority: "P2" }),
    task("urgent", { priority: "P0", status: "working", next: "sand it", blocker: "dust", stage: "implement", kind: "implement" }),
    task("finished", { priority: "P0", status: "done", next: "hidden" }),
  ]);
  await h.store.draftInput(h.id, { kind: "note", taskId: "T01", text: "mind the cat" });
  await h.store.takeDrafts(h.id);
  await h.store.draftInput(h.id, { kind: "note", text: "not sent yet" });
  const text = renderBoard(await h.board(), [child({ taskId: "T02", status: "running", attention: "permission" }), child({ agentId: "archived1", archived: true })], "board");
  for (const part of [
    /批次 B1「Autumn cleanup」开局对齐中（未开始调度） · 完成 1\/3 · P0 1\/2/,
    /本批目标：（未填/,
    /验收标准 1\/2：\n- \[x\] C1 no drips（photo）\n- \[ \] C2 dry/,
    /- M1 \[未到\] Half（Friday）/,
    /- N1 \[批注\] T01：mind the cat/,
    /- D1 \[阻塞\] \[开局\]：Which paint\? 推荐 B/,
    /- R1：Which brush\? → wide/,
    /## 近期关键事件/,
    /- T02 P0 \[进行中 · 实施 · 实施\] urgent\n {2}下一步：sand it\n {2}进展摘要：未写\n {2}等：dust/,
    /worker-a T02 implementer running\/permission/,
  ]) {
    assert.match(text, part);
  }
  assert.doesNotMatch(text, /not sent yet|hidden|archived/);
  assert.ok(text.indexOf("- T02") < text.indexOf("- T01 P2"), "tasks are in priority order");
});

test("render: a stream shows its period and carried work", async () => {
  const h = await setup([STREAM, task("a"), { op: "batch.roll" }]);
  const text = renderBoard(await h.board(), [], "board");
  assert.match(text, /流水「Requests」当前周期 B2（.* 起，每周一自动切换） · 本周期完成 0 · 未结束 1（其中 1 项从上周期带入）/);
  assert.match(text, /自 B1 带入/);
  assert.match(text, /没有未归档的子 agent/);
  assert.doesNotMatch(text, /验收标准/);
});

test("render: views and taskIds narrow the output", async () => {
  const b = board({
    tasks: [
      taskOf("T01", {
        status: "done",
        summary: "line one\nline two",
        summaryAt: "2031-01-01T00:00:00.000Z",
        evidence: [1, 2, 3].map((n) => ({ at: "2031-01-02T00:00:00.000Z", by: "console", text: `proof ${n}` })),
        reports: [{ at: "2031-01-02T00:00:00.000Z", by: "worker-aaaa", text: "fresh report" }],
        artifacts: [{ name: "plan.md", path: "/files/plan.md", at: "x", by: "w" }],
      }),
      taskOf("T02", { status: "working", evidence: [1, 2, 3].map((n) => ({ at: "2031-01-02T00:00:00.000Z", by: "console", text: `step ${n}` })) }),
    ],
    inputs: [{ id: "N1", kind: "explain", taskId: "T01", text: "why?", status: "replied", reply: "because", createdAt: "x" }],
  });
  const all = renderBoard(b, [], "board");
  assert.doesNotMatch(all, /proof|line one|step 1/);
  assert.match(all, /step 2/);
  const one = renderBoard(b, [], "board", ["T01"]);
  for (const part of [/ {4}line one\n {4}line two/, /之后有新证据或上报/, /proof 1/, /fresh report/, /plan\.md \/files\/plan\.md/, /N1 用户：why\? → 回复：because/]) assert.match(one, part);
  assert.doesNotMatch(one, /- T02 P1|近期关键事件/);
  assert.doesNotMatch(renderBoard(b, [], "inputs"), /## 任务|## 子 agent/);
  const facts = renderBoard(b, [child()], "facts");
  assert.doesNotMatch(facts, /## 任务/);
  assert.match(facts, /## 子 agent\n- worker-a/);
});

function toolset() {
  const store = createStore();
  const paseo = fakePaseo();
  const agent = { id: newId(), cwd: "/work/demo-shop" };
  const run = (tool: AgentToolDefinition, input: unknown, as = agent) =>
    tool.execute(tool.input.parse(input), { agent: as, paseo: paseo.api, signal: new AbortController().signal } as never);
  const [read, mutate] = consoleTools(store);
  return { store, paseo, agent, run, read, mutate };
}

test("console_read creates the board on first use and falls back to the board view", async () => {
  const { store, paseo, agent, run, read } = toolset();
  assert.equal(read.name, "console_read");
  assert.match((await run(read, {})).text!, /还没有批次/);
  await store.mutate(agent.id, agent.id, [START, task("Paint the shed")], { children: [] });
  assert.match((await run(read, { view: "everything" })).text!, /## 任务\n- T01/);
  assert.doesNotMatch((await run(read, { view: "inputs" })).text!, /## 任务/);
  assert.match((await run(read, { taskIds: ["T01"] })).text!, /- T01/);
  paseo.children.push(child({ agentId: "lost-one-2222", taskId: null }));
  assert.match((await run(read, { view: "facts" })).text!, /没有任务 label/);
  paseo.fail.list = new Error("offline");
  assert.match((await run(read, {})).text!, /没有未归档的子 agent/);
});

test("console_mutate reports what it created, or explains and writes nothing", async () => {
  const { store, paseo, agent, run, mutate } = toolset();
  assert.equal(mutate.name, "console_mutate");
  assert.match((await run(mutate, { ops: [START, task("a", { status: "done" })] })).text!, /已写入 2 项，新建 B1, T01。revision 1。/);
  const failed = await run(mutate, { ops: [task("b"), { op: "nope" }] });
  assert.equal(failed.isError, true);
  assert.match(failed.text!, /未写入任何内容。\nops\[1\] nope/);
  assert.match(failed.text!, /ops 每项/);
  const stale = await run(mutate, { ops: [task("b")], baseRevision: 0 });
  assert.equal(stale.isError, true);
  assert.equal((await store.read(agent.id))!.tasks.length, 1);
  paseo.children.push(child());
  const finished = await run(mutate, { ops: [{ op: "batch.finish", data: { outcome: "done" } }] });
  assert.equal(finished.isError, undefined);
  assert.match(finished.text!, /注意：\n.*未归档/);
  assert.throws(() => mutate.input.parse({ ops: [] }));
});

test("the tool help mentions every op the store accepts", () => {
  const { mutate } = toolset();
  for (const op of OP_NAMES) assert.ok(mutate.description.includes(op), op);
});

test("console_report writes notes and artifacts to the labelled task", async () => {
  const h = await setup([START, task("a"), task("b")]);
  const { run } = toolset();
  const worker = { id: "worker-1", cwd: "/work" };
  const tool = workerTool(h.store, h.id, "T01");
  const result = await run(tool, { note: "halfway", artifact: { name: "plan.md", content: "x" } }, worker);
  const t = await h.task("T01");
  assert.match(result.text!, new RegExp(`产物已保存：${t.artifacts[0].path}\n进度已记到 T01`));
  assert.deepEqual(t.reports.map((r) => [r.by, r.text]), [["worker-1", "提交产物 plan.md"], ["worker-1", "halfway"]]);
  await run(tool, { taskId: "T02", note: "helping" }, worker);
  assert.equal((await h.task("T02")).reports[0].text, "helping");
  assert.equal((await run(tool, {}, worker)).isError, true);
  assert.equal((await run(workerTool(h.store, h.id, null), { note: "x" }, worker)).isError, true);
  await assert.rejects(async () => run(tool, { taskId: "T09", note: "x" }, worker), /没有任务 T09/);
});
