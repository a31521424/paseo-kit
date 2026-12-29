import type { AgentToolContext } from "@getpaseo/plugin/server";
import { type ChildFact, PARENT_LABEL, ROLE_LABEL, TASK_LABEL } from "../shared/model";

type PaseoApi = AgentToolContext["paseo"];

type Snapshot = {
  id: string;
  title: string | null;
  provider: string;
  status: string;
  labels: Record<string, string>;
  attentionReason?: string | null;
  archivedAt?: string | null;
  workspaceId?: string;
  updatedAt: string;
};

export function toChildFact(agent: Snapshot): ChildFact {
  return {
    agentId: agent.id,
    title: agent.title,
    provider: agent.provider,
    role: agent.labels[ROLE_LABEL] ?? agent.labels.role ?? null,
    taskId: agent.labels[TASK_LABEL] ?? null,
    status: agent.status,
    attention: agent.attentionReason ?? null,
    archived: Boolean(agent.archivedAt),
    workspaceId: agent.workspaceId ?? null,
    updatedAt: agent.updatedAt,
  };
}

/** Sub-agents the console created (Paseo's parent label), archived ones included. */
export async function listChildren(paseo: PaseoApi, consoleId: string): Promise<ChildFact[]> {
  const children: ChildFact[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 5; page += 1) {
    const result = await paseo.agents.list({
      includeBackground: true,
      filter: { labels: { [PARENT_LABEL]: consoleId }, includeArchived: true, includeBackground: true },
      page: { limit: 200, ...(cursor ? { cursor } : {}) },
    });
    for (const entry of result.entries) children.push(toChildFact(entry.agent as unknown as Snapshot));
    if (!result.pageInfo.hasMore || !result.pageInfo.nextCursor) break;
    cursor = result.pageInfo.nextCursor;
  }
  return children;
}
