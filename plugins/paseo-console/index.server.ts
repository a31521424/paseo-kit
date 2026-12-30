import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { CONSOLE_METADATA_KEY, INPUT_KIND_LABELS, PARENT_LABEL, readMarker, TASK_LABEL } from "./shared/model";
import {
  artifactReadRpc,
  batchArchivedRpc,
  boardGetRpc,
  boardWatch,
  consoleActivateRpc,
  consoleExitRpc,
  inputDiscardRpc,
  inputDraftRpc,
  inputSendRpc,
  reviewConfirmRpc,
  taskPriorityRpc,
} from "./shared/rpc";
import { chatQuestion } from "./server/chat-ask";
import { listChildren } from "./server/facts";
import { consolePrompt, FORMER_PROMPT, subagentPrompt } from "./server/prompt";
import { createStore } from "./server/store";
import { consoleTools, workerTool } from "./server/tools";

type Pending = { kind: "activate" | "exit"; scope?: string };

export default function contribute(server: PluginServerContext) {
  const store = createStore();
  const pending = new Map<string, Pending>();

  server.addHook("agent.open.before", async ({ request }) => {
    if (request.background || request.purpose !== "interactive") return;
    await store.ready;
    const marker = readMarker(request.metadata);
    const parent = request.labels[PARENT_LABEL];
    const canPrompt = request.capabilities.appendSystemPrompt;
    const canTools = request.capabilities.tools;
    const prompts = [...(request.appendSystemPrompt ?? [])];
    const tools = [...request.tools];

    if (marker?.role === "console" && !parent) {
      if (canPrompt) prompts.push(consolePrompt({ consoleId: request.agentId, scope: marker.scope }));
      if (canTools) tools.push(...consoleTools(store));
    } else if (marker?.role === "former") {
      if (canPrompt) prompts.push(FORMER_PROMPT);
    } else if (parent && store.knownConsoles().has(parent)) {
      const taskId = request.labels[TASK_LABEL] ?? null;
      if (canPrompt) prompts.push(subagentPrompt({ consoleId: parent, taskId }));
      if (canTools) tools.push(workerTool(store, parent, taskId));
    } else {
      return;
    }
    return { ...request, appendSystemPrompt: prompts, tools };
  });

  // Apply a pending /console or /console-exit once the agent's turn ends; for consoles, also notice
  // a question left in chat that never reached the board.
  server.addHook("agent.turn.after", async ({ agent, outcome }, { paseo }) => {
    const job = pending.get(agent.id);
    if (job) {
      pending.delete(agent.id);
      await finishSwitch(paseo, agent.id, job).catch((error) => console.error("[paseo-console] switch failed", error));
      return;
    }
    await store.ready;
    if (outcome.kind !== "completed" || !store.knownConsoles().has(agent.id)) return;
    await noticeChatAsk(paseo, agent.id).catch((error) => console.error("[paseo-console] chat ask check failed", error));
  });

  server.addHook("agent.turn.before", async ({ agent }) => {
    await store.ready;
    if (!store.knownConsoles().has(agent.id)) return;
    await store.setChatAsk(agent.id, null).catch(() => undefined);
  });

  async function noticeChatAsk(paseo: PluginHandlerContext["paseo"], consoleId: string) {
    const board = await store.read(consoleId);
    if (!board?.batch) return;
    const page = await paseo.agents.ref(consoleId).timeline.refetch({ direction: "tail", limit: 30 });
    const last = [...page.entries].reverse().find((entry) => entry.item.type === "assistant_message");
    const reply = last?.item.type === "assistant_message" ? last.item.text : "";
    const openAsk = board.decisions.some((d) => d.status === "open" && d.mode === "ask");
    const question = openAsk ? null : chatQuestion(reply);
    await store.setChatAsk(consoleId, question ? { at: last?.timestamp ?? new Date().toISOString(), text: question } : null);
  }

  async function finishSwitch(paseo: PluginHandlerContext["paseo"], agentId: string, job: Pending) {
    const ref = paseo.agents.ref(agentId);
    await ref.reload();
    const text =
      job.kind === "activate"
        ? `[paseo-console] 本会话已启用为控制台${job.scope ? `，范围：${job.scope}` : ""}。先 console_read，再用 batch.start 开始（流水或批次模式），把手上在做的事登记成任务。`
        : "[paseo-console] 本会话已退出控制台角色，之后按普通会话工作。";
    await ref.send(text, { activeTurnBehavior: "queue" });
  }

  server.handle(consoleActivateRpc, async ({ agentId, scope }, { paseo }) => {
    const ref = paseo.agents.ref(agentId);
    const snapshot = (await ref.refresh())?.agent;
    if (!snapshot) throw new Error("找不到这个 agent");
    if (snapshot.labels?.[PARENT_LABEL]) throw new Error("这是某个 agent 派出的子 agent，不能当控制台");
    if (readMarker(snapshot.metadata)?.role === "console") return { state: "already" as const, message: "已经是控制台" };
    await ref.setMetadata({ [CONSOLE_METADATA_KEY]: { role: "console", since: new Date().toISOString(), ...(scope ? { scope } : {}) } });
    await store.ensure(agentId, snapshot.cwd);
    const job: Pending = { kind: "activate", scope };
    if (snapshot.status === "running" || snapshot.status === "initializing") {
      pending.set(agentId, job);
      return { state: "pending_idle" as const, message: "当前这一轮结束后自动生效（会重开会话）" };
    }
    await finishSwitch(paseo, agentId, job);
    return { state: "reloaded" as const, message: "已启用控制台" };
  });

  server.handle(consoleExitRpc, async ({ agentId }, { paseo }) => {
    const ref = paseo.agents.ref(agentId);
    const snapshot = (await ref.refresh())?.agent;
    const marker = readMarker(snapshot?.metadata);
    if (!snapshot || marker?.role !== "console") return { state: "not_console" as const, message: "这个会话不是控制台" };
    await ref.setMetadata({ [CONSOLE_METADATA_KEY]: { ...marker, role: "former", since: new Date().toISOString() } });
    const job: Pending = { kind: "exit" };
    if (snapshot.status === "running" || snapshot.status === "initializing") {
      pending.set(agentId, job);
      return { state: "pending_idle" as const, message: "当前这一轮结束后退出" };
    }
    await finishSwitch(paseo, agentId, job);
    return { state: "reloaded" as const, message: "已退出控制台" };
  });

  server.handle(boardGetRpc, async ({ consoleId }, { paseo }) => ({
    board: await store.read(consoleId),
    children: await listChildren(paseo, consoleId).catch(() => []),
  }));

  server.handle(boardWatch, async ({ consoleId }, { push, signal }) => {
    const send = async () => {
      if (!signal.aborted) await push({ board: await store.read(consoleId) }).catch(() => undefined);
    };
    const stop = store.onChange((changed) => {
      if (changed === consoleId) void send();
    });
    await send();
    return () => {
      stop();
    };
  });

  server.handle(inputDraftRpc, async ({ consoleId, ...input }) => ({ id: await store.draftInput(consoleId, input) }));
  server.handle(inputDiscardRpc, async ({ consoleId, id }) => ({ ok: await store.discardInput(consoleId, id) }));
  server.handle(taskPriorityRpc, async ({ consoleId, taskId, priority }) => ({
    ok: await store.setPriority(consoleId, taskId, priority),
  }));
  server.handle(reviewConfirmRpc, async ({ consoleId, id }) => ({ ok: await store.confirmReview(consoleId, id) }));
  server.handle(artifactReadRpc, async ({ consoleId, path }) => store.readArtifact(consoleId, path));
  server.handle(batchArchivedRpc, async ({ consoleId, batchId }) => ({ archive: await store.readArchived(consoleId, batchId) }));

  server.handle(inputSendRpc, async ({ consoleId }, { paseo }) => {
    const drafts = await store.takeDrafts(consoleId);
    if (!drafts.length) return { sent: 0, queued: false };
    const lines = drafts.map((input) => {
      const target = [input.taskId, input.decisionId].filter(Boolean).join(" ");
      return `- ${input.id} [${INPUT_KIND_LABELS[input.kind]}]${target ? ` ${target}` : ""}：${input.text}`;
    });
    const message = [
      `[看板消息] 用户从控制台看板发来 ${drafts.length} 条。先 console_read，处理后对每条 input.ack 或 input.reply（答复写在看板上），聊天里只回一句：`,
      ...lines,
      ...(drafts.some((input) => input.kind === "correct")
        ? ["更正针对你已做的决定：评估影响后调整计划（必要时改派或回退），再对该 R 项 decision.close，answer 写调整结果。"]
        : []),
    ].join("\n");
    try {
      await paseo.agents.ref(consoleId).send(message, { activeTurnBehavior: "queue" });
    } catch (error) {
      await store.returnDrafts(consoleId, drafts);
      throw error;
    }
    return { sent: drafts.length, queued: true };
  });

  return () => {
    pending.clear();
  };
}
