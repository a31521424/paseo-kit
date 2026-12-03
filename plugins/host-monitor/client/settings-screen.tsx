import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsInput, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import { formatMountList, parseMountList } from "../shared/mounts";
import { settingsDefinition } from "../shared/settings";
import { HOST_STATS_QUERY_KEY } from "./stats";

export function SettingsScreen({ theme }: PluginSurfaceProps) {
  const settings = useSettings(settingsDefinition);
  const queryClient = useQueryClient();
  // The text being edited; null until it changes.
  const [draft, setDraft] = useState<string | null>(null);

  if (settings.status !== "ready") {
    return (
      <Text style={{ color: theme.colors.foregroundMuted }}>
        {settings.status === "loading" ? "Loading settings..." : settings.error}
      </Text>
    );
  }
  const saved = formatMountList(settings.values.hiddenMounts);
  const dirty = draft !== null && formatMountList(parseMountList(draft)) !== saved;
  const save = () => {
    if (draft === null) return;
    void settings
      .save({ ...settings.values, hiddenMounts: parseMountList(draft) }, settings.revision)
      .then((ok) => {
        if (!ok) return;
        setDraft(null);
        void queryClient.invalidateQueries({ queryKey: HOST_STATS_QUERY_KEY });
      });
  };

  return (
    <View style={{ gap: 24 }}>
      {settings.saveError ? (
        <Text style={{ color: theme.colors.statusDanger }}>{settings.saveError}</Text>
      ) : null}
      <SettingsSection title="Sidebar">
        <SettingsCard>
          <SettingsSwitch
            label="Show latency"
            hint="Adds a line with the round-trip time from this app to the host, measured about every two seconds."
            value={settings.values.showLatency}
            onValueChange={(showLatency) => void settings.save({ ...settings.values, showLatency }, settings.revision)}
          />
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="Disks">
        <SettingsCard>
          <SettingsInput
            label="Hidden mount points"
            hint="Paths separated by commas. A disk mounted at any of them is left out of the disk list and the sidebar total, such as a scratch disk shared by every container on the machine."
            initialValue={saved}
            placeholder="/scratch, /mnt/cache"
            onChangeText={setDraft}
          />
          <SettingsAction
            label="Save hidden mount points"
            actionLabel="Save"
            disabled={!dirty || settings.saving}
            onPress={save}
          />
        </SettingsCard>
      </SettingsSection>
    </View>
  );
}
