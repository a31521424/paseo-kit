// The server entry: hooks, console activation and exit, and the RPC handlers.
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { z } from "zod";
import contribute from "../index.server";
import * as rpc from "../shared/rpc";
import { CONSOLE_METADATA_KEY, readMarker } from "../shared/model";
import { fakePaseo, fakeServer, openRequest, parentOf } from "./fakes";
import { ask, newId, setup, START, task } from "./helpers";

const marker = (role: "console" | "former", scope?: string) => ({ [CONSOLE_METADATA_KEY]: { role, since: "2031-01-01T00:00:00.000Z", ...(scope ? { scope } : {}) } });

function plugin() {
  const paseo = fakePaseo();
  const fake = fakeServer(paseo);
  const cleanup = contribute(fake.server) as () => void;
  const open = (data: Record<string, unknown>) => fake.hook("agent.open.before", { request: openRequest(data) });
  return { paseo, ...fake, cleanup, open };
}

/** What a session sees of the hook's output; a difference here reopens it. */
const seen = (request: any) =>
  JSON.stringify({
    ...request,
    tools: request.tools.map((t: any) => ({ name: t.name, title: t.title, description: t.description, input: z.toJSONSchema(t.input) })),
  });
const toolNames = (request: any) => request.tools.map((t: any) => t.name);

/** A console with a board on disk, written by another store than the plugin's own. */
const consoleOnDisk = () => setup([START, task("a")]);

test("open: a console gets its instructions and both tools after what was already there", async () => {
  const p = plugin();
  const existing = { name: "other", description: "", input: z.object({}), execute: () => ({}) };
  const result = await p.open({ agentId: "agent-1", metadata: marker("console", "demo shop"), tools: [existing], env: { A: "1" } });
  assert.equal(result.appendSystemPrompt[0], "existing");
  assert.match(result.appendSystemPrompt[1], /控制台 agent ID：agent-1。用户给的范围：demo shop。/);
  assert.deepEqual(toolNames(result), ["other", "console_read", "console_mutate"]);
  assert.deepEqual(result.env, { A: "1" });
});

test("open: a former console is told so and gets no tools", async () => {
  const result = await plugin().open({ metadata: marker("former") });
  assert.match(result.appendSystemPrompt[1], /已退出控制台角色/);
  assert.deepEqual(result.tools, []);
});

test("open: a console's sub-agent gets the report tool, with or without a task label", async () => {
  const h = await consoleOnDisk();
  const p = plugin();
  const labelled = await p.open({ labels: { ...parentOf(h.id), "paseo-console.task": "T01" } });
  assert.match(labelled.appendSystemPrompt[1], /负责看板任务 T01/);
  assert.deepEqual(toolNames(labelled), ["console_report"]);
  assert.match(labelled.tools[0].description, /你的任务是 T01/);
  const plain = await p.open({ labels: parentOf(h.id) });
  assert.doesNotMatch(plain.appendSystemPrompt[1], /负责看板任务/);
  // A console marker on a sub-agent does not make it a console.
  assert.deepEqual(toolNames(await p.open({ labels: parentOf(h.id), metadata: marker("console") })), ["console_report"]);
});

// Regression: right after a plugin start the known consoles were still being read from disk, so
// a worker opened then lost its instructions and tool.
test("open: a sub-agent is recognised in the very first call after the plugin starts", async () => {
  const h = await consoleOnDisk();
  assert.deepEqual(toolNames(await plugin().open({ labels: parentOf(h.id) })), ["console_report"]);
});

test("open: other agents are left alone", async () => {
  const h = await consoleOnDisk();
  const p = plugin();
  assert.equal(await p.open({}), undefined);
  assert.equal(await p.open({ labels: parentOf("someone-else") }), undefined);
  assert.equal(await p.open({ metadata: { [CONSOLE_METADATA_KEY]: { role: "boss" } } }), undefined);
  for (const data of [{ background: true }, { purpose: "history" }]) {
    assert.equal(await p.open({ ...data, metadata: marker("console") }), undefined);
    assert.equal(await p.open({ ...data, labels: parentOf(h.id) }), undefined);
  }
});

test("open: respects what the provider supports", async () => {
  const h = await consoleOnDisk();
  const p = plugin();
  const caps = (tools: boolean, appendSystemPrompt: boolean) => ({ capabilities: { tools, appendSystemPrompt, disabledTools: [], mcpServers: true } });
  for (const who of [{ metadata: marker("console") }, { labels: parentOf(h.id) }]) {
    const promptOnly = await p.open({ ...who, ...caps(false, true) });
    assert.deepEqual([promptOnly.tools.length, promptOnly.appendSystemPrompt.length], [0, 2]);
    const toolsOnly = await p.open({ ...who, ...caps(true, false) });
    assert.deepEqual(toolsOnly.appendSystemPrompt, ["existing"]);
    assert.ok(toolsOnly.tools.length > 0);
  }
  const without = await p.open({ metadata: marker("console"), appendSystemPrompt: undefined });
  assert.equal(without.appendSystemPrompt.length, 1);
});

test("open: the result is byte-identical across calls, board changes and plugin restarts", async () => {
  const h = await consoleOnDisk();
  for (const data of [
    { agentId: h.id, metadata: marker("console", "demo shop") },
    { agentId: h.id, metadata: marker("former") },
    { labels: { ...parentOf(h.id), "paseo-console.task": "T01" } },
  ]) {
    const p = plugin();
    const first = seen(await p.open(data));
    assert.equal(seen(await p.open(data)), first);
    // The board changes through this plugin instance and on disk.
    await p.rpc(rpc.inputDraftRpc, { consoleId: h.id, kind: "note", text: "x" });
    await p.rpc(rpc.taskPriorityRpc, { consoleId: h.id, taskId: "T01", priority: "P0" });
    assert.equal(seen(await p.open(data)), first);
    p.cleanup();
    assert.equal(seen(await plugin().open(data)), first);
  }
});

test("open: activating again later does not change a console's instructions", async () => {
  const p = plugin();
  const again = { [CONSOLE_METADATA_KEY]: { role: "console", since: "2032-02-02T00:00:00.000Z" } };
  assert.equal(seen({ ...(await p.open({ metadata: again })), metadata: {} }), seen({ ...(await p.open({ metadata: marker("console") })), metadata: {} }));
});

test("activate: an idle agent is marked, reloaded and told to start", async () => {
  const p = plugin();
  const id = newId();
  const agent = p.paseo.addAgent(id);
  const result = await p.rpc(rpc.consoleActivateRpc, { agentId: id, scope: "demo shop" });
  assert.equal(result.state, "reloaded");
  assert.deepEqual([readMarker(agent.metadata)!.role, readMarker(agent.metadata)!.scope], ["console", "demo shop"]);
  assert.deepEqual(p.paseo.calls.map((c) => c.call), ["reload", "send"]);
  assert.match(p.paseo.calls[1].text!, /已启用为控制台，范围：demo shop/);
  assert.deepEqual(p.paseo.calls[1].options, { activeTurnBehavior: "queue" });
  assert.equal((await p.rpc(rpc.boardGetRpc, { consoleId: id })).board.project, "demo-shop");
  assert.equal((await p.rpc(rpc.consoleActivateRpc, { agentId: id })).state, "already");
  assert.equal(p.paseo.calls.length, 2);
  // Its sub-agents are recognised without a restart.
  assert.deepEqual(toolNames(await p.open({ labels: parentOf(id) })), ["console_report"]);
});

test("activate: a running agent switches once, when its turn ends", async () => {
  for (const status of ["running", "initializing"]) {
    const p = plugin();
    const id = newId();
    p.paseo.addAgent(id, { status });
    assert.equal((await p.rpc(rpc.consoleActivateRpc, { agentId: id })).state, "pending_idle");
    assert.equal(p.paseo.calls.length, 0);
    await p.hook("agent.turn.after", { agent: { id: "someone-else" }, outcome: { kind: "completed" } });
    assert.equal(p.paseo.calls.length, 0);
    await p.hook("agent.turn.after", { agent: { id }, outcome: { kind: "canceled", reason: "x" } });
    assert.deepEqual(p.paseo.calls.map((c) => c.call), ["reload", "send"]);
    await p.hook("agent.turn.after", { agent: { id }, outcome: { kind: "completed" } });
    assert.equal(p.paseo.calls.length, 2);
  }
});

test("activate: unknown agents and sub-agents are refused", async () => {
  const p = plugin();
  await assert.rejects(p.rpc(rpc.consoleActivateRpc, { agentId: newId() }), /找不到这个 agent/);
  const id = newId();
  const agent = p.paseo.addAgent(id, { labels: parentOf("console-x") });
  await assert.rejects(p.rpc(rpc.consoleActivateRpc, { agentId: id }), /不能当控制台/);
  assert.deepEqual(agent.metadata, {});
});

test("exit: keeps the board, marks the agent as former and reloads it", async () => {
  const p = plugin();
  const id = newId();
  const agent = p.paseo.addAgent(id);
  assert.equal((await p.rpc(rpc.consoleExitRpc, { agentId: id })).state, "not_console");
  assert.equal((await p.rpc(rpc.consoleExitRpc, { agentId: newId() })).state, "not_console");
  await p.rpc(rpc.consoleActivateRpc, { agentId: id, scope: "demo shop" });
  p.paseo.calls.length = 0;
  assert.equal((await p.rpc(rpc.consoleExitRpc, { agentId: id })).state, "reloaded");
  assert.deepEqual([readMarker(agent.metadata)!.role, readMarker(agent.metadata)!.scope], ["former", "demo shop"]);
  assert.match(p.paseo.calls[1].text!, /已退出控制台角色/);
  assert.ok((await p.rpc(rpc.boardGetRpc, { consoleId: id })).board);
  assert.equal((await p.rpc(rpc.consoleActivateRpc, { agentId: id })).state, "reloaded");
});

test("exit: while running it waits for the turn, and overrides a pending activation", async () => {
  const p = plugin();
  const id = newId();
  p.paseo.addAgent(id, { status: "running" });
  await p.rpc(rpc.consoleActivateRpc, { agentId: id });
  assert.equal((await p.rpc(rpc.consoleExitRpc, { agentId: id })).state, "pending_idle");
  await p.hook("agent.turn.after", { agent: { id }, outcome: { kind: "completed" } });
  assert.equal(p.paseo.calls.filter((c) => c.call === "send").length, 1);
  assert.match(p.paseo.calls[1].text!, /已退出/);
});

test("cleanup drops switches that have not happened yet", async () => {
  const p = plugin();
  const id = newId();
  p.paseo.addAgent(id, { status: "running" });
  await p.rpc(rpc.consoleActivateRpc, { agentId: id });
  p.cleanup();
  await p.hook("agent.turn.after", { agent: { id }, outcome: { kind: "completed" } });
  assert.equal(p.paseo.calls.length, 0);
});

test("a switch that fails after the turn is logged, not thrown into the hook", async (t) => {
  const logged = mock.method(console, "error", () => {});
  t.after(() => logged.mock.restore());
  const p = plugin();
  const id = newId();
  p.paseo.addAgent(id, { status: "running" });
  await p.rpc(rpc.consoleActivateRpc, { agentId: id });
  p.paseo.fail.send = new Error("offline");
  await p.hook("agent.turn.after", { agent: { id }, outcome: { kind: "completed" } });
  assert.equal(logged.mock.callCount(), 1);
});

const says = (text: string) => [
  { timestamp: "2031-01-01T00:00:00.000Z", item: { type: "assistant_message", text: "earlier，要不要继续？" } },
  { timestamp: "2031-01-01T00:01:00.000Z", item: { type: "assistant_message", text } },
  { timestamp: "2031-01-01T00:02:00.000Z", item: { type: "tool_call", text: "" } },
];

test("turn hooks: a question left in chat is flagged and cleared when the next turn starts", async () => {
  const h = await consoleOnDisk();
  const p = plugin();
  const chatAsk = async () => (await p.rpc(rpc.boardGetRpc, { consoleId: h.id })).board.chatAsk ?? null;
  const agent = p.paseo.addAgent(h.id, { timeline: says("做完了。要不要发布？") });
  const after = (kind = "completed") => p.hook("agent.turn.after", { agent: { id: h.id }, outcome: { kind } });
  await after("failed");
  assert.equal(await chatAsk(), null);
  await after();
  assert.deepEqual(await chatAsk(), { at: "2031-01-01T00:01:00.000Z", text: "要不要发布？" });
  await p.hook("agent.turn.before", { agent: { id: h.id } });
  assert.equal(await chatAsk(), null);
  agent.timeline = says("做完了。");
  await after();
  assert.equal(await chatAsk(), null);
});

test("turn hooks: a chat question is not flagged while the board already asks one", async () => {
  const h = await setup([START, ask("Which paint?")]);
  const p = plugin();
  p.paseo.addAgent(h.id, { timeline: says("要不要发布？") });
  await p.hook("agent.turn.after", { agent: { id: h.id }, outcome: { kind: "completed" } });
  assert.equal((await p.rpc(rpc.boardGetRpc, { consoleId: h.id })).board.chatAsk ?? null, null);
});

test("turn hooks: agents that are not consoles are ignored", async () => {
  const p = plugin();
  const id = newId();
  p.paseo.addAgent(id, { timeline: says("要不要发布？") });
  await p.hook("agent.turn.before", { agent: { id } });
  await p.hook("agent.turn.after", { agent: { id }, outcome: { kind: "completed" } });
  assert.equal((await p.rpc(rpc.boardGetRpc, { consoleId: id })).board, null);
});

test("input.send delivers all drafts in one queued message", async () => {
  const h = await setup([START, task("a"), { op: "review.add", data: { question: "q", chosen: "c", reason: "r" } }]);
  const p = plugin();
  const draft = (input: object) => p.rpc(rpc.inputDraftRpc, { consoleId: h.id, ...input });
  assert.deepEqual(await p.rpc(rpc.inputSendRpc, { consoleId: h.id }), { sent: 0, queued: false });
  assert.equal(p.paseo.calls.length, 0);
  await draft({ kind: "note", taskId: "T01", text: "mind the cat" });
  await draft({ kind: "explain", text: "why?" });
  assert.deepEqual(await p.rpc(rpc.inputSendRpc, { consoleId: h.id }), { sent: 2, queued: true });
  const [message] = p.paseo.calls;
  assert.equal(message.agentId, h.id);
  assert.deepEqual(message.options, { activeTurnBehavior: "queue" });
  assert.match(message.text!, /发来 2 条.*\n- N1 \[批注\] T01：mind the cat\n- N2 \[请解释\]：why\?$/);
  await draft({ kind: "correct", decisionId: "R1", text: "the other one" });
  await p.rpc(rpc.inputSendRpc, { consoleId: h.id });
  assert.match(p.paseo.calls[1].text!, /- N3 \[更正\] R1：the other one\n更正针对你已做的决定/);
});

// Regression: a failed send left the drafts marked as sent, so they were neither delivered nor resendable.
test("input.send keeps the drafts when the message cannot be delivered", async () => {
  const h = await setup([START]);
  const p = plugin();
  await p.rpc(rpc.inputDraftRpc, { consoleId: h.id, kind: "note", text: "mind the cat" });
  p.paseo.fail.send = new Error("offline");
  await assert.rejects(p.rpc(rpc.inputSendRpc, { consoleId: h.id }), /offline/);
  assert.equal((await p.rpc(rpc.boardGetRpc, { consoleId: h.id })).board.inputs[0].status, "draft");
  p.paseo.fail.send = undefined;
  assert.deepEqual(await p.rpc(rpc.inputSendRpc, { consoleId: h.id }), { sent: 1, queued: true });
});

test("the remaining RPCs answer from the store, in the shape their contract declares", async () => {
  const h = await setup([START, task("a"), { op: "review.add", data: { question: "q", chosen: "c", reason: "r" } }]);
  const path = await h.store.addArtifact(h.id, "T01", "worker", "plan.md", "x");
  const p = plugin();
  const consoleId = h.id;
  const call = async (contract: { name: string; output: z.ZodType }, input: object) => contract.output.parse(await p.rpc(contract, { consoleId, ...input }));
  const { id } = (await call(rpc.inputDraftRpc, { kind: "note", text: "x" })) as { id: string };
  assert.deepEqual(await call(rpc.inputDiscardRpc, { id }), { ok: true });
  assert.deepEqual(await call(rpc.taskPriorityRpc, { taskId: "T01", priority: "P2" }), { ok: true });
  assert.deepEqual(await call(rpc.reviewConfirmRpc, { id: "R1" }), { ok: true });
  assert.deepEqual(await call(rpc.artifactReadRpc, { path }), { text: "x", truncated: false });
  assert.deepEqual(await call(rpc.batchArchivedRpc, { batchId: "B1" }), { archive: null });
  p.paseo.fail.list = new Error("offline");
  assert.deepEqual(((await call(rpc.boardGetRpc, {})) as { children: unknown[] }).children, []);
});

test("every contract has a handler and none widens the owner-only default", () => {
  const p = plugin();
  const contracts = Object.values(rpc) as { name: string; permissions?: unknown }[];
  assert.deepEqual([...p.handlers.keys()].sort(), contracts.map((c) => c.name).sort());
  for (const contract of contracts) assert.equal(contract.permissions, undefined, contract.name);
});

test("board.watch pushes now and on every change of its own board, until it is released", async () => {
  const h = await consoleOnDisk();
  const other = await consoleOnDisk();
  const p = plugin();
  const boards: any[] = [];
  const abort = new AbortController();
  const stop = await p.rpc(rpc.boardWatch, { consoleId: h.id }, { signal: abort.signal, push: async (event: any) => void boards.push(event.board) });
  assert.equal(boards.length, 1);
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  await p.rpc(rpc.inputDraftRpc, { consoleId: h.id, kind: "note", text: "x" });
  await settle();
  assert.equal(boards.at(-1).inputs.length, 1);
  await p.rpc(rpc.inputDraftRpc, { consoleId: other.id, kind: "note", text: "x" });
  await settle();
  assert.equal(boards.length, 2);
  stop();
  await p.rpc(rpc.inputDraftRpc, { consoleId: h.id, kind: "note", text: "y" });
  await settle();
  assert.equal(boards.length, 2);
});
