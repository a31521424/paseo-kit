import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createHistoryLog } from "./server/history-log";
import { startSampler } from "./server/sampler";
import { DEFAULT_RECORDING, recordingSettings } from "./shared/recording";
import { hostStatsRpc } from "./shared/stats";

export default function contribute(server: PluginServerContext) {
  const log = createHistoryLog();
  const settings = server.registerSettings(recordingSettings);
  const applySettings = (state: Awaited<ReturnType<typeof settings.read>>) => {
    // Unreadable settings must not delete or write anything.
    log.configure(state.status === "ready" ? state.values : DEFAULT_RECORDING);
    if (state.status !== "ready") {
      console.warn(`[host-monitor] Not recording, the settings are invalid: ${state.error}`);
    }
  };
  // Subscribed first, so a change during the read is not lost; a read that ends after it is older.
  let changed = false;
  const unsubscribe = settings.subscribe((state) => {
    changed = true;
    applySettings(state);
  });
  void settings.read().then(
    (state) => {
      if (!changed) applySettings(state);
    },
    (error: unknown) => console.error("[host-monitor] Could not read the recording settings", error),
  );
  const sampler = startSampler({ onReading: (reading) => void log.write(reading) });
  server.handle(hostStatsRpc, () => sampler.read());
  return () => {
    void unsubscribe();
    sampler.stop();
  };
}
