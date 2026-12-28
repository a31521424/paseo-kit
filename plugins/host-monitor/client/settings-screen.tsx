import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsCard, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import { settingsDefinition } from "../shared/settings";

export function SettingsScreen({ theme }: PluginSurfaceProps) {
  const settings = useSettings(settingsDefinition);
  if (settings.status !== "ready") {
    return (
      <Text style={{ color: theme.colors.foregroundMuted }}>
        {settings.status === "loading" ? "Loading settings..." : settings.error}
      </Text>
    );
  }
  return (
    <View style={{ gap: 24 }}>
      <SettingsSection title="Sidebar">
        <SettingsCard>
          <SettingsSwitch
            label="Show latency"
            hint={settings.saveError ?? "Adds a line with the round-trip time from this app to the host, measured about every two seconds."}
            value={settings.values.showLatency}
            onValueChange={(showLatency) => void settings.save({ ...settings.values, showLatency }, settings.revision)}
          />
        </SettingsCard>
      </SettingsSection>
    </View>
  );
}
