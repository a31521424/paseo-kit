import {
  type PluginComposerPillItemProps,
  type PluginWorkspaceLayout,
  useAgent,
  useSubscription,
  useWorkspaceLayout,
} from "@getpaseo/plugin/client";
import { ComposerPill } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { deriveAttention } from "../shared/attention";
import { type Board, readMarker } from "../shared/model";
import { boardWatch } from "../shared/rpc";

export function openBoard(layout: Pick<PluginWorkspaceLayout, "open">, agentId: string) {
  layout.open({ panelId: "board", params: { agentId } }, { placement: { type: "beside" } });
}

export function BoardPill({ agentId, workspaceId }: PluginComposerPillItemProps) {
  const isConsole = useAgent(agentId, (agent) => readMarker(agent.metadata)?.role === "console");
  if (!isConsole) return null;
  return <ConsolePill agentId={agentId} workspaceId={workspaceId} />;
}

function ConsolePill({ agentId, workspaceId }: { agentId: string; workspaceId: string }) {
  const layout = useWorkspaceLayout(workspaceId);
  const [board, setBoard] = useState<Board | null>(null);
  useSubscription(boardWatch, { consoleId: agentId }, (event) => setBoard(event.board));
  const tasks = board?.tasks ?? [];
  const counted = tasks.filter((t) => t.status !== "moved_out" && t.status !== "dropped");
  const done = counted.filter((t) => t.status === "done").length;
  // Same numbers as the board header: only what the user can act on, plus unsent drafts.
  const att = board ? deriveAttention(board) : null;
  const yours = att ? att.asks.length + att.reviews.length + (att.chat ? 1 : 0) : 0;
  const progress = board?.batch?.mode === "stream" ? "" : ` ${done}/${counted.length}`;
  const label = board?.batch
    ? `看板${progress}${yours ? ` · 待你 ${yours}` : ""}${att?.drafts.length ? ` · 待发 ${att.drafts.length}` : ""}`
    : "看板";
  return <ComposerPill icon="LayoutDashboard" label={label} title="打开控制台看板" onPress={() => openBoard(layout, agentId)} />;
}
