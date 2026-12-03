import type { PluginClientContext } from "@getpaseo/plugin/client";
import { SettingsScreen } from "./client/settings-screen";
import { HostStatusItem } from "./client/sidebar";

export default function contribute(client: PluginClientContext) {
  client.addSidebarFooterItem({ id: "host-status", title: "Host status", Component: HostStatusItem });
  client.addSettingsScreen({ id: "settings", title: "Host monitor", icon: "HardDrive", Component: SettingsScreen });
  return () => {};
}
