import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const settingsDefinition = defineSettings({
  id: "host-monitor",
  scope: "host",
  version: 1,
  schema: z.object({
    /** The Latency line in the sidebar footer, which pings the host every two seconds. */
    showLatency: z.boolean().default(false),
    /**
     * The sidebar line merges CPU and GPU into one Compute figure (their average) and RAM and
     * VRAM into one Memory figure (used over total, added together).
     */
    combineMetrics: z.boolean().default(false),
    /**
     * One visibility switch per metric, all on by default: a switch hides the figure from the
     * sidebar line and its row from the popover. The daemon samples everything regardless, so
     * switching a metric back on shows history again. GPU and VRAM only matter when a readable
     * GPU is present. Additive fields: stored version-1 documents without them parse to the
     * defaults, so the schema version stays 1.
     */
    showCpu: z.boolean().default(true),
    showGpu: z.boolean().default(true),
    showMemory: z.boolean().default(true),
    showVram: z.boolean().default(true),
    showDisk: z.boolean().default(true),
    showNetwork: z.boolean().default(true),
  }),
});
