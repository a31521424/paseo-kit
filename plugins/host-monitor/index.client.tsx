import type { PluginClientContext } from "@getpaseo/plugin/client";
import { RecordingSettings } from "./client/recording";
import { HostStatusItem } from "./client/sidebar";

export default function contribute(client: PluginClientContext) {
  client.addSidebarFooterItem({ id: "host-status", title: "Host status", Component: HostStatusItem });
  client.addSettingsScreen({
    id: "recording",
    title: "Recording",
    icon: "FileSpreadsheet",
    Component: RecordingSettings,
  });
  return () => {};
}
