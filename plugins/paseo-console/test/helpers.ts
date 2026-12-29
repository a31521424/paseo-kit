import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createStore, type RawOp, type Store } from "../server/store";
import type { Board, ChildFact, Task } from "../shared/model";

export const STATE = join(homedir(), ".local", "state", "paseo-console");
export const ARTIFACTS = join(homedir(), ".local", "share", "paseo-console");
assert.equal(homedir(), process.env.PASEO_CONSOLE_TEST_HOME, "tests must run through test/register.mjs");

let counter = 0;
export const newId = () => `console-${process.pid}-${(counter += 1)}`;

export const boardFile = (id: string) => join(STATE, id, "board.json");
export const readDisk = async (id: string) => JSON.parse(await readFile(boardFile(id), "utf8"));
export const readEvents = async (id: string) =>
  (await readFile(join(STATE, id, "events.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));

export const START: RawOp = { op: "batch.start", data: { title: "Autumn cleanup", scope: "demo shop", go: true } };
export const STREAM: RawOp = { op: "batch.start", data: { title: "Requests", scope: "demo shop", mode: "stream" } };
export const PLAN: RawOp = { op: "batch.start", data: { title: "Autumn cleanup", scope: "demo shop" } };
export const task = (title: string, data: Record<string, unknown> = {}): RawOp => ({
  op: "task.upsert",
  data: { title, priority: "P1", ...data },
});
export const ask = (question: string, data: Record<string, unknown> = {}): RawOp => ({
  op: "decision.open",
  data: { question, options: [{ key: "A", label: "keep" }, { key: "B", label: "replace" }], recommend: "B", ...data },
});

/** One board plus shorthands that fail the test when the store does not answer as expected. */
export async function setup(ops: RawOp[] = [], store: Store = createStore(), id = newId()) {
  await store.ensure(id, "/work/demo-shop");
  const mutate = (list: RawOp[], children: ChildFact[] = [], baseRevision?: number) =>
    store.mutate(id, id, list, { children, baseRevision });
  const board = async () => (await store.read(id)) as Board;
  const h = {
    id,
    store,
    mutate,
    board,
    async apply(list: RawOp[], children: ChildFact[] = []) {
      const result = await mutate(list, children);
      assert.deepEqual(result.errors, []);
      assert.equal(result.ok, true);
      return { ...result, board: result.board! };
    },
    /** Rejected ops must leave both the served board and the file untouched. */
    async rejects(list: RawOp[], pattern: RegExp, children: ChildFact[] = []) {
      const before = structuredClone(await board());
      const disk = await readFile(boardFile(id), "utf8");
      const result = await mutate(list, children);
      assert.equal(result.ok, false);
      assert.match(result.errors.join("\n"), pattern);
      assert.deepEqual(await board(), before);
      assert.equal(await readFile(boardFile(id), "utf8"), disk);
      return result;
    },
    async task(taskId: string): Promise<Task> {
      const found = (await board()).tasks.find((t) => t.id === taskId);
      assert.ok(found, `no task ${taskId}`);
      return found;
    },
  };
  if (ops.length) await h.apply(ops);
  return h;
}

export function child(data: Partial<ChildFact> = {}): ChildFact {
  return {
    agentId: "worker-aaaa-1111",
    title: "worker",
    provider: "demo",
    role: "implementer",
    taskId: "T01",
    status: "idle",
    attention: null,
    archived: false,
    workspaceId: null,
    updatedAt: "2021-01-01T00:00:00.000Z",
    ...data,
  };
}

export function board(data: Partial<Board> = {}): Board {
  const at = "2021-01-01T00:00:00.000Z";
  return {
    consoleId: "console-x",
    revision: 1,
    updatedAt: at,
    project: "demo-shop",
    batch: {
      id: "B1",
      mode: "batch",
      title: "Autumn cleanup",
      scope: "demo shop",
      criteria: [],
      milestones: [],
      status: "active",
      goAt: at,
      startedAt: at,
    },
    pastBatches: [],
    tasks: [],
    decisions: [],
    inputs: [],
    timeline: [],
    artifactDir: null,
    counters: { task: 0, decision: 0, input: 0, batch: 1, milestone: 0, criterion: 0, review: 0 },
    ...data,
  };
}

export function taskOf(id: string, data: Partial<Task> = {}): Task {
  const at = "2021-01-01T00:00:00.000Z";
  return {
    id,
    title: `Task ${id}`,
    priority: "P1",
    order: 1,
    status: "queued",
    refs: [],
    addedAfterStart: false,
    evidence: [],
    reports: [],
    artifacts: [],
    createdAt: at,
    updatedAt: at,
    reviewedAt: at,
    ...data,
  };
}
