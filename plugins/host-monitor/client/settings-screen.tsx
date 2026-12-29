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
  const save = (patch: Partial<Parameters<typeof settings.save>[0]>) =>
    void settings.save({ ...settings.values, ...patch }, settings.revision);
  return (
    <View style={{ gap: 24 }}>
      <SettingsSection title="Sidebar line">
        <SettingsCard>
          <SettingsSwitch
            label="Show CPU"
            hint="The CPU figure in the sidebar line and the CPU row in the popover."
            value={settings.values.showCpu}
            onValueChange={(showCpu) => save({ showCpu })}
          />
          <SettingsSwitch
            label="Show GPU"
            hint="The GPU figure in the sidebar line and the GPU row in the popover; only when a readable GPU is present."
            value={settings.values.showGpu}
            onValueChange={(showGpu) => save({ showGpu })}
          />
          <SettingsSwitch
            label="Show RAM"
            hint="The RAM figure in the sidebar line and the RAM row in the popover."
            value={settings.values.showMemory}
            onValueChange={(showMemory) => save({ showMemory })}
          />
          <SettingsSwitch
            label="Show VRAM"
            hint="The VRAM row in the popover; only when a readable GPU is present."
            value={settings.values.showVram}
            onValueChange={(showVram) => save({ showVram })}
          />
          <SettingsSwitch
            label="Show disk"
            hint="The disk figure in the sidebar line and the disk section in the popover."
            value={settings.values.showDisk}
            onValueChange={(showDisk) => save({ showDisk })}
          />
          <SettingsSwitch
            label="Show network speeds"
            hint="Download and upload figures in the sidebar line and the popover."
            value={settings.values.showNetwork}
            onValueChange={(showNetwork) => save({ showNetwork })}
          />
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="Options">
        <SettingsCard>
          <SettingsSwitch
            label="Combine CPU/GPU and RAM/VRAM"
            hint="Replaces the sidebar line's CPU and RAM figures with one Compute figure (CPU and GPU averaged) and one Memory figure (RAM and VRAM used over total). Compute follows Show CPU, Memory follows Show RAM. Without a readable GPU the line is unchanged."
            value={settings.values.combineMetrics}
            onValueChange={(combineMetrics) => save({ combineMetrics })}
          />
          <SettingsSwitch
            label="Show latency"
            hint="Adds a line with the round-trip time from this app to the host, measured about every two seconds."
            value={settings.values.showLatency}
            onValueChange={(showLatency) => save({ showLatency })}
          />
        </SettingsCard>
      </SettingsSection>
      {settings.saveError ? (
        <Text style={{ color: theme.colors.statusDanger, fontSize: 12 }}>{settings.saveError}</Text>
      ) : null}
    </View>
  );
}