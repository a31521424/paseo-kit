import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { Text } from "react-native";
import {
  KEEP_DAYS_OPTIONS,
  RECORDED_METRICS,
  recordingSettings,
  type RecordedMetric,
  type RecordingValues,
} from "../shared/recording";

const LABELS: Record<RecordedMetric, string> = {
  cpu: "CPU usage",
  memory: "RAM",
  disk: "Disk",
  network: "Network speed",
};

/** What the daemon of this host writes to its CSV files; the same on every device. */
export function RecordingSettings({ theme, host }: PluginSurfaceProps) {
  const settings = useSettings(recordingSettings);
  if (settings.status === "loading") return null;
  if (settings.status !== "ready") {
    return (
      <SettingsSection title="Recording">
        <SettingsCard>
          {settings.status === "error" ? (
            // The host did not answer; its settings may be fine, so no reset here.
            <SettingsAction
              label="Could not load the recording settings"
              hint={settings.error}
              actionLabel="Try again"
              onPress={() => void settings.reload()}
            />
          ) : (
            <SettingsAction
              label="The saved recording settings cannot be read"
              hint={settings.saveError ?? settings.error}
              actionLabel="Reset"
              onPress={() => void settings.reset()}
            />
          )}
        </SettingsCard>
      </SettingsSection>
    );
  }
  const { values, revision } = settings;
  const save = (patch: Partial<RecordingValues>) => void settings.save({ ...values, ...patch }, revision);
  const days = [...new Set([...KEEP_DAYS_OPTIONS, values.keepDays])].sort((a, b) => a - b);
  return (
    <SettingsSection title={`Recording on ${host.label}`}>
      <SettingsCard>
        <SettingsSwitch
          label="Record to CSV files"
          hint="One row every 2 seconds, one file per day, in the host-monitor folder of this host's Paseo home (~/.paseo). Up to about 3 MB a day."
          value={values.enabled}
          disabled={settings.saving}
          onValueChange={(enabled) => save({ enabled })}
        />
        {values.enabled ? (
          <SettingsSelect
            label="Keep files for"
            hint="Older files are deleted, also right after you choose a shorter time."
            value={String(values.keepDays)}
            options={days.map((n) => ({ value: String(n), label: n === 1 ? "1 day" : `${n} days` }))}
            disabled={settings.saving}
            onValueChange={(keepDays) => save({ keepDays: Number(keepDays) })}
          />
        ) : null}
        {values.enabled
          ? RECORDED_METRICS.map((metric) => (
              <SettingsSwitch
                key={metric}
                label={LABELS[metric]}
                value={!values.excluded.includes(metric)}
                disabled={settings.saving}
                onValueChange={(on) => {
                  const others = values.excluded.filter((key) => key !== metric);
                  save({ excluded: on ? others : [...others, metric] });
                }}
              />
            ))
          : null}
      </SettingsCard>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, marginTop: 8 }}>
        Applies to this host, on every device. Turning recording off keeps the files already written.
      </Text>
      {settings.saveError ? (
        <Text style={{ color: theme.colors.statusDanger, fontSize: 12, marginTop: 4 }}>
          {settings.saveError}
        </Text>
      ) : null}
    </SettingsSection>
  );
}
