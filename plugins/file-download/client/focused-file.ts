import type { PluginWorkspaceLayoutState } from "@getpaseo/plugin/client";

export function focusedFile({ tabs, focusedTabId }: PluginWorkspaceLayoutState): string | null {
  const tab = tabs.find((candidate) => candidate.id === focusedTabId);
  return tab?.panelId === "paseo/file" && typeof tab.params.path === "string" ? tab.params.path : null;
}
