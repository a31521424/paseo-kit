import type { AgentToolContext, PluginServerContext } from "@getpaseo/plugin/server";
import type { ChildFact } from "../shared/model";
import { PARENT_LABEL, ROLE_LABEL, TASK_LABEL } from "../shared/model";

export interface FakeAgent {
  status: string;
  cwd: string;
  labels: Record<string, string>;
  metadata: Record<string, unknown>;
  /** Newest last, as the timeline page returns them. */
  timeline: { timestamp: string; item: { type: string; text: string } }[];
}

export function fakePaseo(children: ChildFact[] = []) {
  const agents = new Map<string, FakeAgent>();
  const calls: { agentId: string; call: string; text?: string; options?: unknown }[] = [];
  const fail: { send?: Error; list?: Error } = {};
  const api = {
    agents: {
      async list({ filter }: { filter: { labels: Record<string, string> } }) {
        if (fail.list) throw fail.list;
        return {
          entries: children.map((c) => ({
            agent: {
              id: c.agentId,
              title: c.title,
              provider: c.provider,
              status: c.status,
              labels: { ...filter.labels, ...(c.taskId ? { [TASK_LABEL]: c.taskId } : {}), ...(c.role ? { [ROLE_LABEL]: c.role } : {}) },
              updatedAt: c.updatedAt,
            },
          })),
          pageInfo: { hasMore: false, nextCursor: null },
        };
      },
      ref(agentId: string) {
        return {
          async refresh() {
            const agent = agents.get(agentId);
            return agent ? { agent: { id: agentId, ...agent } } : null;
          },
          async setMetadata(patch: Record<string, unknown>) {
            Object.assign(agents.get(agentId)!.metadata, patch);
          },
          async reload() {
            calls.push({ agentId, call: "reload" });
          },
          async send(text: string, options: unknown) {
            if (fail.send) throw fail.send;
            calls.push({ agentId, call: "send", text, options });
          },
          timeline: {
            async refetch() {
              return { entries: agents.get(agentId)?.timeline ?? [] };
            },
          },
        };
      },
    },
  };
  return {
    api: api as unknown as AgentToolContext["paseo"],
    calls,
    fail,
    children,
    addAgent(id: string, data: Partial<FakeAgent> = {}) {
      const agent: FakeAgent = { status: "idle", cwd: "/work/demo-shop", labels: {}, metadata: {}, timeline: [], ...data };
      agents.set(id, agent);
      return agent;
    },
  };
}

type Handler = (input: any, context: any) => any;

/** A PluginServerContext that records what the plugin registers and lets a test call it. */
export function fakeServer(paseo: ReturnType<typeof fakePaseo>) {
  const hooks = new Map<string, Handler>();
  const handlers = new Map<string, Handler>();
  const server = {
    addHook: (name: string, handler: Handler) => {
      hooks.set(name, handler);
      return () => hooks.delete(name);
    },
    handle: (contract: { name: string }, handler: Handler) => void handlers.set(contract.name, handler),
  };
  return {
    server: server as unknown as PluginServerContext,
    hooks,
    handlers,
    hook: (name: string, payload: unknown) => hooks.get(name)!(payload, { paseo: paseo.api }),
    rpc: (contract: { name: string }, input: unknown, context: object = {}) => handlers.get(contract.name)!(input, { paseo: paseo.api, ...context }),
  };
}

export function openRequest(data: Record<string, unknown> = {}) {
  return {
    agentId: "agent-1",
    workspaceId: null,
    provider: "demo",
    cwd: "/work/demo-shop",
    reason: "resume",
    purpose: "interactive",
    title: null,
    background: false,
    labels: {},
    metadata: {},
    capabilities: { tools: true, disabledTools: [], appendSystemPrompt: true, mcpServers: true },
    appendSystemPrompt: ["existing"],
    tools: [],
    env: {},
    mcpServers: {},
    ...data,
  };
}

export const parentOf = (consoleId: string) => ({ [PARENT_LABEL]: consoleId });
