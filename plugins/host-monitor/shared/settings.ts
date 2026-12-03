import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const settingsDefinition = defineSettings({
  id: "host-monitor",
  scope: "host",
  version: 1,
  schema: z.object({
    /** A disk mounted at one of these paths is left out of the disk figures. */
    hiddenMounts: z.array(z.string()).default([]),
  }),
});

export type HostMonitorSettings = z.infer<typeof settingsDefinition.schema>;
