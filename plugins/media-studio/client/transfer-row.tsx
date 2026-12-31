import type { PluginTheme } from "@getpaseo/plugin";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { formatBytes } from "../shared/media";
import { messages } from "./i18n";
import { dismissTransfer, useTransfers, type Transfer } from "./state";
import { Button, ProgressBar } from "./ui";

/** Re-renders every second while `active`, for countdowns. */
function useTicker(active: boolean): void {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setTick((value) => value + 1), 1000);
    return () => clearInterval(timer);
  }, [active]);
}

/** One upload or download: progress, what it is waiting for, and its buttons. */
export function TransferRow({ theme, transfer, onShow }: { theme: PluginTheme; transfer: Transfer; onShow?(path: string): void }) {
  const { t } = useTranslation(messages);
  const { colors } = theme;
  useTicker(transfer.status === "retrying");
  const progress = transfer.total > 0 ? transfer.done / transfer.total : transfer.status === "done" ? 1 : 0;
  const amounts = `${formatBytes(transfer.done)} / ${formatBytes(transfer.total)}`;
  const resumed = transfer.resumedFrom > 0 ? ` · ${t("transfers.resumedFrom", { size: formatBytes(transfer.resumedFrom) })}` : "";
  const seconds = transfer.retryAt ? Math.max(0, Math.ceil((transfer.retryAt - Date.now()) / 1000)) : 0;
  const status =
    transfer.status === "running"
      ? amounts + resumed
      : transfer.status === "retrying"
        ? `${seconds > 0 ? t("transfers.retrying", { seconds }) : t("transfers.reconnecting")} · ${amounts}`
        : transfer.status === "paused"
          ? t("transfers.paused", { amounts })
          : transfer.status === "done"
            ? (transfer.savedTo ? t("transfers.savedTo", { folder: transfer.savedTo }) : t("transfers.done")) + resumed
            : transfer.status === "canceled"
              ? t("transfers.canceled")
              : transfer.kind === "upload" && transfer.resume
                ? t("transfers.failedKept", { error: transfer.error ?? t("transfers.failed") })
                : (transfer.error ?? t("transfers.failed"));
  const active = transfer.status === "running" || transfer.status === "retrying" || transfer.status === "paused";
  return (
    <View style={{ gap: 4, paddingVertical: 4 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Icon name={transfer.kind === "upload" ? "Upload" : "Download"} size={13} color={colors.foregroundMuted} />
        <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 12, flex: 1 }}>
          {transfer.name}
        </Text>
        {transfer.status === "done" && transfer.resultPath && onShow ? (
          <Button theme={theme} compact icon="Eye" accessibilityLabel={t("transfers.show")} onPress={() => onShow(transfer.resultPath!)} />
        ) : null}
        {transfer.pause ? <Button theme={theme} compact icon="Pause" accessibilityLabel={t("transfers.pause")} onPress={transfer.pause} /> : null}
        {transfer.resume ? <Button theme={theme} compact icon="Play" accessibilityLabel={t("transfers.resume")} onPress={transfer.resume} /> : null}
        {(active || transfer.resume) && transfer.cancel ? (
          <Button theme={theme} compact icon="X" accessibilityLabel={t("transfers.cancel")} onPress={transfer.cancel} />
        ) : (
          <Button theme={theme} compact icon="X" accessibilityLabel={t("transfers.dismiss")} onPress={() => dismissTransfer(transfer.id)} />
        )}
      </View>
      <ProgressBar
        theme={theme}
        value={progress}
        tone={transfer.status === "failed" ? "danger" : transfer.status === "done" ? "success" : "accent"}
      />
      <Text
        numberOfLines={2}
        style={{
          color: transfer.status === "failed" ? colors.statusDanger : transfer.status === "retrying" ? colors.statusWarning : colors.foregroundMuted,
          fontSize: 10,
        }}
      >
        {status}
      </Text>
    </View>
  );
}

/** Downloads of one file, for a viewer shown where the Media panel's transfer list is not. */
export function FileDownloads({ theme, path }: { theme: PluginTheme; path: string }) {
  const downloads = useTransfers().filter((transfer) => transfer.kind === "download" && transfer.target === path && transfer.status !== "canceled");
  if (downloads.length === 0) return null;
  return (
    <View>
      {downloads.map((transfer) => (
        <TransferRow key={transfer.id} theme={theme} transfer={transfer} />
      ))}
    </View>
  );
}
