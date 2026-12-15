import type { PluginClientContext } from "@getpaseo/plugin/client";
import { createHostCheck, downloadFile, NOT_A_FILE } from "./client/downloads";
import { focusedFile } from "./client/focused-file";
import { createHistoryPanel } from "./client/history-panel";
import { NoticeHost } from "./client/notice-host";
import { currentWorkspace, isWeb, listenForSaveShortcut } from "./client/web";

export default function contribute(client: PluginClientContext) {
  if (!isWeb) return () => {};
  const ownsServer = createHostCheck(client.rpc);

  client.addCommandCenterItem({
    id: "download-current-file",
    title: "Download current file",
    icon: "Download",
    keywords: ["download", "save", "file", "export"],
    context: "workspace",
    onSelect({ workspaceLayout, rpc }) {
      const path = focusedFile(workspaceLayout.get());
      // Paseo shows a thrown error as a toast.
      if (!path) throw new Error(NOT_A_FILE);
      void downloadFile(rpc, workspaceLayout.workspaceId, path);
    },
  });
  client.addCommandCenterItem({
    id: "open-downloads",
    title: "Open downloads",
    icon: "FolderDown",
    keywords: ["download", "history", "files"],
    context: "workspace",
    onSelect({ workspaceLayout }) {
      workspaceLayout.open({ panelId: "downloads" });
    },
  });
  client.addWorkspacePanel({
    id: "downloads",
    title: "Downloads",
    icon: "FolderDown",
    context: "workspace",
    locations: ["workspace", "explorer"],
    Component: createHistoryPanel(client.rpc),
  });
  client.addSidebarFooterItem({ id: "notices", title: "Download notices", Component: NoticeHost });

  // Listen after the file editor so its Save command always gets first refusal.
  return listenForSaveShortcut((event) => {
    const workspace = currentWorkspace();
    if (!workspace || !ownsServer(workspace.serverId)) return;
    event.preventDefault();
    const path = focusedFile(client.workspaceLayout(workspace.workspaceId).get());
    if (path) void downloadFile(client.rpc, workspace.workspaceId, path);
  });
}
