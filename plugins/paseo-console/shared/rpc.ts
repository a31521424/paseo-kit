import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { archivedBatchSchema, boardSchema, childFactSchema, INPUT_KINDS, PRIORITIES } from "./model";

const consoleRef = z.object({ consoleId: z.string() });

export const boardGetRpc = defineRpc({
  name: "board.get",
  input: consoleRef,
  output: z.object({ board: boardSchema.nullable(), children: z.array(childFactSchema) }),
});

/** Pushes the board (and its derived facts) whenever it changes. */
export const boardWatch = defineSubscription({
  name: "board.watch",
  input: consoleRef,
  event: z.object({ board: boardSchema.nullable() }),
});

export const inputDraftRpc = defineRpc({
  name: "input.draft",
  input: consoleRef.extend({
    kind: z.enum(INPUT_KINDS),
    taskId: z.string().optional(),
    decisionId: z.string().optional(),
    text: z.string().min(1),
  }),
  output: z.object({ id: z.string() }),
});

export const inputDiscardRpc = defineRpc({
  name: "input.discard",
  input: consoleRef.extend({ id: z.string() }),
  output: z.object({ ok: z.boolean() }),
});

export const inputSendRpc = defineRpc({
  name: "input.send",
  input: consoleRef,
  output: z.object({ sent: z.number(), queued: z.boolean() }),
});

export const taskPriorityRpc = defineRpc({
  name: "task.priority",
  input: consoleRef.extend({ taskId: z.string(), priority: z.enum(PRIORITIES) }),
  output: z.object({ ok: z.boolean() }),
});

export const consoleActivateRpc = defineRpc({
  name: "console.activate",
  input: z.object({ agentId: z.string(), scope: z.string().optional() }),
  output: z.object({ state: z.enum(["reloaded", "pending_idle", "already"]), message: z.string() }),
});

export const consoleExitRpc = defineRpc({
  name: "console.exit",
  input: z.object({ agentId: z.string() }),
  output: z.object({ state: z.enum(["reloaded", "pending_idle", "not_console"]), message: z.string() }),
});

export const artifactReadRpc = defineRpc({
  name: "artifact.read",
  input: consoleRef.extend({ path: z.string() }),
  output: z.object({ text: z.string(), truncated: z.boolean() }),
});

export const batchArchivedRpc = defineRpc({
  name: "batch.archived",
  input: consoleRef.extend({ batchId: z.string() }),
  output: z.object({ archive: archivedBatchSchema.nullable() }),
});

export const reviewConfirmRpc = defineRpc({
  name: "review.confirm",
  input: consoleRef.extend({ id: z.string() }),
  output: z.object({ ok: z.boolean() }),
});
