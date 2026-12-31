import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsInput, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import { formatMountList, parseMountList, parseShownList } from "../shared/mounts";
import { settingsDefinition } from "../shared/settings";
import { HOST_STATS_QUERY_KEY } from "./stats";

export function SettingsScreen({ theme }: PluginSurfaceProps) {
  const settings = useSettings(settingsDefinition);
  const queryClient = useQueryClient();
  // The text being edited in each field; null until it changes.
  const [hiddenDraft, setHiddenDraft] = useState<string | null>(null);
  const [shownDraft, setShownDraft] = useState<string | null>(null);

  if (settings.status !== "ready") {
    return (
      <Text style={{ color: theme.colors.foregroundMuted }}>
        {settings.status === "loading" ? "Loading settings..." : settings.error}
      </Text>
    );
  }
  const savedHidden = formatMountList(settings.values.hiddenMounts);
  const savedShown = formatMountList(settings.values.shownDisks);
  const hiddenMounts = hiddenDraft === null ? settings.values.hiddenMounts : parseMountList(hiddenDraft);
  const shownDisks = shownDraft === null ? settings.values.shownDisks : parseShownList(shownDraft);
  const dirty = formatMountList(hiddenMounts) !== savedHidden || formatMountList(shownDisks) !== savedShown;
  const save = () => {
    void settings.save({ ...settings.values, hiddenMounts, shownDisks }, settings.revision).then((ok) => {
      if (!ok) return;
      setHiddenDraft(null);
      setShownDraft(null);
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
            hint="Paths separated by commas. A detected disk mounted at any of them is left out of the disk list and the sidebar total, such as a scratch disk shared by every container on the machine."
            initialValue={savedHidden}
            placeholder="/scratch, /mnt/cache"
            onChangeText={setHiddenDraft}
          />
          <SettingsInput
            label="Show paths and devices"
            hint="Separated by commas, and shown even when hidden above. A path adds the filesystem it is on, such as /tmp on an overlay or a network mount. A device name (nvme1n1, /dev/sdb, /dev/mapper/vg-data) adds the whole device with its size, mounted or not. A device already listed gains the path or name instead of a second row."
            initialValue={savedShown}
            placeholder="/tmp, nvme1n1"
            onChangeText={setShownDraft}
          />
          <SettingsAction
            label="Save disk settings"
            actionLabel="Save"
            disabled={!dirty || settings.saving}
            onPress={save}
          />
        </SettingsCard>
      </SettingsSection>
    </View>
  );
}
