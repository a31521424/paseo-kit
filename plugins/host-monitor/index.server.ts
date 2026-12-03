import v8 from "node:v8";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { startSampler } from "./server/sampler";
import { settingsDefinition } from "./shared/settings";
import { hostStatsRpc } from "./shared/stats";

// The plugin process validates every daemon message with one generated function of about 11 MB
// (`safeParse_WSOutboundMessageSchema` in @getpaseo/protocol). Once it is hot, V8's Maglev compiler
// optimizes it on a worker thread, taking about 500 MB of native memory per compile, and again after
// each deopt; glibc keeps that memory, so the process spiked to almost 1 GB. Turbofan already skips a
// function this large, so without Maglev it stays in the interpreter. The flag must be set before
// the function gets hot, and this bundle is evaluated before the daemon client connects.
v8.setFlagsFromString("--no-maglev");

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
  return () => {
    unsubscribe();
    sampler.stop();
  };
}
