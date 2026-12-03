import type { PluginServerContext } from "@getpaseo/plugin/server";
import { startSampler } from "./server/sampler";
import { settingsDefinition } from "./shared/settings";
import { hostPingRpc, hostStatsRpc } from "./shared/stats";

export default function contribute(server: PluginServerContext) {
  const sampler = startSampler();
  const settings = server.registerSettings(settingsDefinition);
  const applySettings = (state: Awaited<ReturnType<typeof settings.read>>) => {
    if (state.status === "ready") sampler.hideMounts(state.values.hiddenMounts);
    else console.warn(`[host-monitor] Ignoring invalid settings: ${state.error}`);
  };
  const settingsReady = settings.read().then(applySettings, (error: unknown) => {
    console.error("[host-monitor] Could not read settings", error);
  });
  const unsubscribe = settings.subscribe(applySettings);
  server.handle(hostStatsRpc, async () => {
    // The first answer already leaves out hidden disks.
    await settingsReady;
    return sampler.read();
  });
  server.handle(hostPingRpc, () => ({}));
  return () => {
    unsubscribe();
    sampler.stop();
  };
}
