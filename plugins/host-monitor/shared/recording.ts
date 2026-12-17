import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { METRICS } from "./settings";

export const KEEP_DAYS_OPTIONS = [1, 3, 7, 14, 30, 90, 365] as const;

/**
 * What the daemon records to CSV files. Host scope, unlike the display settings: it writes with no
 * app open, so it cannot follow what one phone or laptop shows.
 */
export const recordingSettings = defineSettings({
  id: "recording",
  scope: "host",
  version: 1,
  schema: z.object({
    enabled: z.boolean().default(false),
    /** Days with a file, today included. Older files are deleted while recording is on. */
    keepDays: z.number().int().min(1).max(3650).default(14),
    /** Metrics left out; a metric added later is recorded without a change here. */
    excluded: z.array(z.enum(METRICS)).default([]),
  }),
});
export type RecordingValues = z.output<typeof recordingSettings.schema>;
export const DEFAULT_RECORDING: RecordingValues = recordingSettings.schema.parse({});
