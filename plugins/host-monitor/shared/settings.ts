import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const settingsDefinition = defineSettings({
  id: "host-monitor",
  scope: "host",
  version: 1,
  schema: z.object({
    /** The Latency line in the sidebar footer, which pings the host every two seconds. */
    showLatency: z.boolean().default(false),
    /** A disk mounted at one of these paths is left out of the disk figures. */
    hiddenMounts: z.array(z.string()).default([]),
    /**
     * Shown even when not detected or hidden: paths (the filesystem each is on) and block devices
     * by name ("nvme1n1", "/dev/nvme1n1", "/dev/mapper/vg-data"). Absent in earlier saves: empty.
     */
    shownDisks: z.array(z.string()).default([]),
  }),
});
