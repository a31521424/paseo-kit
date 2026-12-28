import type { PluginServerContext } from "@getpaseo/plugin/server";
import { startSampler } from "./server/sampler";
import { settingsDefinition } from "./shared/settings";
import { hostPingRpc, hostStatsRpc } from "./shared/stats";

export default function contribute(server: PluginServerContext) {
  const sampler = startSampler();
  server.registerSettings(settingsDefinition);
  server.handle(hostStatsRpc, () => sampler.read());
  server.handle(hostPingRpc, () => ({}));
  return () => sampler.stop();
}
