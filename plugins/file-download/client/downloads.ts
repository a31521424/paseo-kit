import type { PluginClientContext } from "@getpaseo/plugin/client";
import { useSyncExternalStore } from "react";
import { closeRpc, hostRpc, openRpc, readRpc } from "../shared/download";
import { saveFile } from "./web";

type Rpc = PluginClientContext["rpc"];

export interface DownloadRecord {
  id: string;
  /** As the file tab holds it; the daemon resolves it against the workspace. */
  path: string;
  name: string;
  workspaceId: string;
  startedAt: number;
  status: "downloading" | "done" | "failed";
  received: number;
  total: number;
  error: string | null;
}

export interface Notice {
  message: string;
  variant: "info" | "success" | "error";
}

// History lives in this page's memory only: a reload starts it over.
let records: readonly DownloadRecord[] = [];
const recordListeners = new Set<() => void>();
const noticeListeners = new Set<(notice: Notice) => void>();
let nextId = 1;

function setRecords(next: readonly DownloadRecord[]): void {
  records = next;
  for (const listener of recordListeners) listener();
}

function updateRecord(id: string, patch: Partial<DownloadRecord>): void {
  setRecords(records.map((record) => (record.id === id ? { ...record, ...patch } : record)));
}

export function useDownloadRecords(): readonly DownloadRecord[] {
  return useSyncExternalStore(
    (listener) => {
      recordListeners.add(listener);
      return () => recordListeners.delete(listener);
    },
    () => records,
  );
}

export function removeRecord(id: string): void {
  setRecords(records.filter((record) => record.id !== id));
}

export function clearFinishedRecords(): void {
  setRecords(records.filter((record) => record.status === "downloading"));
}

/** Shows a toast through the mounted notice host, if any; see NoticeHost. */
export function notify(notice: Notice): void {
  for (const listener of noticeListeners) listener(notice);
}

export function subscribeNotices(listener: (notice: Notice) => void): () => void {
  noticeListeners.add(listener);
  return () => noticeListeners.delete(listener);
}

export const NOT_A_FILE = "The current tab is not a file. Open a file preview first.";

/** Downloads the given file tab path in chunks and records it in the history. */
export async function downloadFile(rpc: Rpc, workspaceId: string, path: string): Promise<void> {
  const id = String(nextId++);
  const name = path.split("/").filter(Boolean).at(-1) ?? path;
  setRecords([
    { id, path, name, workspaceId, startedAt: Date.now(), status: "downloading", received: 0, total: 0, error: null },
    ...records,
  ]);
  notify({ message: `Downloading ${name}`, variant: "info" });
  let transferId: string | null = null;
  try {
    const transfer = await rpc(openRpc, { workspaceId, path });
    transferId = transfer.transferId;
    updateRecord(id, { total: transfer.size });
    const parts: Uint8Array[] = [];
    let offset = 0;
    while (offset < transfer.size) {
      const chunk = await rpc(readRpc, { transferId, offset });
      if (chunk.byteLength === 0) throw new Error("The download ended early.");
      parts.push(chunk);
      offset += chunk.byteLength;
      updateRecord(id, { received: offset });
    }
    saveFile(parts, transfer.name);
    updateRecord(id, { status: "done", received: transfer.size });
    notify({ message: `Downloaded ${name}`, variant: "success" });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    updateRecord(id, { status: "failed", error: message });
    notify({ message: `Could not download ${name}: ${message}`, variant: "error" });
  } finally {
    if (transferId) void rpc(closeRpc, { transferId }).catch(() => undefined);
  }
}

/**
 * The daemon's server ID, fetched once. With several hosts connected, each host's copy of the plugin
 * hears the shortcut; only the one that owns the workspace on screen answers it.
 */
export function createHostCheck(rpc: Rpc): (serverId: string) => boolean {
  let own: string | null = null;
  void rpc(hostRpc, {})
    .then((result) => {
      own = result.serverId;
      return undefined;
    })
    .catch(() => undefined);
  // Never send the focused file path to a host whose identity is still unknown.
  return (serverId) => own === serverId;
}
