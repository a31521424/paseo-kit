import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** Bytes per chunk, sent as one binary RPC message: small enough for relays and proxies. */
export const CHUNK_BYTES = 4 * 1024 * 1024;
/** Largest file the plugin assembles in the browser's memory. */
export const MAX_FILE_BYTES = 1024 * 1024 * 1024;

/** This daemon's server ID, so only the host that owns the open file answers the shortcut. */
export const hostRpc = defineRpc({
  name: "download.host",
  input: z.object({}),
  output: z.object({ serverId: z.string().nullable() }),
});

/** `path` is as the file tab holds it: absolute, under ~, or relative to the workspace directory. */
export const openRpc = defineRpc({
  name: "download.open",
  input: z.object({ workspaceId: z.string(), path: z.string() }),
  output: z.object({ transferId: z.string(), name: z.string(), size: z.number() }),
});

/** The bytes from `offset` on, at most CHUNK_BYTES; empty at the end of the file. */
export const readRpc = defineRpc({
  name: "download.read",
  input: z.object({ transferId: z.string(), offset: z.number().int().nonnegative() }),
  output: z.instanceof(Uint8Array),
});

export const closeRpc = defineRpc({
  name: "download.close",
  input: z.object({ transferId: z.string() }),
  output: z.object({}),
});
