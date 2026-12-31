import type { PluginServerContext } from "@getpaseo/plugin/server";
import { startSampler } from "./server/sampler";
import { settingsDefinition } from "./shared/settings";
import { hostPingRpc, hostStatsRpc } from "./shared/stats";

export default function contribute(server: PluginServerContext) {
  const sampler = startSampler();
  const settings = server.registerSettings(settingsDefinition);
  const applySettings = async (state: Awaited<ReturnType<typeof settings.read>>) => {
    if (state.status === "ready") {
      const { hiddenMounts, shownDisks } = state.values;
      await sampler.configureDisks({ hidden: hiddenMounts, shown: shownDisks });
    } else console.warn(`[host-monitor] Ignoring invalid settings: ${state.error}`);
  };
  const settingsReady = settings.read().then(applySettings, (error: unknown) => {
    console.error("[host-monitor] Could not read settings", error);
  });
  const unsubscribe = settings.subscribe((state) => void applySettings(state));
  server.handle(hostStatsRpc, async () => {
    // The first answer already follows the disk settings.
    await settingsReady;
    return sampler.read();
  });
  server.handle(hostPingRpc, () => ({}));
  return () => {
    unsubscribe();
    sampler.stop();
  };
}
