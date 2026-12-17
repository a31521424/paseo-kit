import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

/** The figures that can be recorded, in the order of their columns. */
export const RECORDED_METRICS = ["cpu", "memory", "disk", "network"] as const;
export type RecordedMetric = (typeof RECORDED_METRICS)[number];

export const KEEP_DAYS_OPTIONS = [1, 3, 7, 14, 30, 90, 365] as const;

/** What the daemon records to CSV files. Host scope: it writes with no app open. */
export const recordingSettings = defineSettings({
  id: "recording",
  scope: "host",
  version: 1,
  schema: z.object({
    enabled: z.boolean().default(false),
    /** Days with a file, today included. Older files are deleted while recording is on. */
    keepDays: z.number().int().min(1).max(3650).default(14),
    /** Metrics left out; a metric added later is recorded without a change here. */
    excluded: z.array(z.enum(RECORDED_METRICS)).default([]),
  }),
});
export type RecordingValues = z.output<typeof recordingSettings.schema>;
export const DEFAULT_RECORDING: RecordingValues = recordingSettings.schema.parse({});
