import type { PluginClientContext } from "@getpaseo/plugin/client";
import { consoleActivateRpc, consoleExitRpc } from "./shared/rpc";
import { BoardPanel } from "./client/board";
import { BoardPill, openBoard } from "./client/pill";

export default function contribute(client: PluginClientContext) {
  const cleanups = [
    client.addAgentPanel({
      id: "board",
      title: "控制台看板",
      icon: "LayoutDashboard",
      minWidth: 380,
      Component: BoardPanel,
    }),
    client.addComposerPillItem({ id: "board", title: "控制台看板", Component: BoardPill }),
    client.addSlashCommand({
      name: "console",
      description: "把当前会话设为项目控制台，并打开看板",
      argumentHint: "<本批范围>",
      context: "agent",
      async onSubmit({ agent, args, rpc, workspaceLayout }) {
        await rpc(consoleActivateRpc, { agentId: agent.id, scope: args.trim() || undefined });
        openBoard(workspaceLayout, agent.id);
      },
    }),
    client.addSlashCommand({
      name: "console-exit",
      description: "退出控制台角色（看板保留为只读记录）",
      argumentHint: "",
      context: "agent",
      async onSubmit({ agent, rpc }) {
        await rpc(consoleExitRpc, { agentId: agent.id });
      },
    }),
    client.addSlashCommand({
      name: "board",
      description: "打开控制台看板",
      argumentHint: "",
      context: "agent",
      onSubmit({ agent, workspaceLayout }) {
        openBoard(workspaceLayout, agent.id);
      },
    }),
    client.addCommandCenterItem({
      id: "open-board",
      title: "打开控制台看板",
      icon: "LayoutDashboard",
      keywords: ["console", "board", "控制台", "看板", "调度台"],
      context: "agent",
      onSelect({ agent, workspaceLayout }) {
        openBoard(workspaceLayout, agent.id);
      },
    }),
  ];
  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}
