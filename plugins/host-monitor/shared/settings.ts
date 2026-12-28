import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const settingsDefinition = defineSettings({
  id: "host-monitor",
  scope: "host",
  version: 1,
  schema: z.object({
    /** The Latency line in the sidebar footer, which pings the host every two seconds. */
    showLatency: z.boolean().default(false),
  }),
});
