// Mount point lists, shared by the daemon (which hides disks) and the settings screen (which edits
// the list as one line of text).

/** Absolute paths without trailing slashes, each once, in the order given. */
export function normalizeMountList(paths: readonly string[]): string[] {
  const normalized = paths
    .map((entry) => entry.trim())
    .filter((entry) => entry.startsWith("/"))
    .map((entry) => entry.replace(/\/+$/, "") || "/");
  return [...new Set(normalized)];
}

/** "/scratch, /mnt/cache" -> ["/scratch", "/mnt/cache"]. Commas separate, so paths may contain spaces. */
export function parseMountList(text: string): string[] {
  return normalizeMountList(text.split(","));
}

/**
 * Entries of the list of disks to show: absolute paths, normalized like hidden mount points, and
 * bare device names such as "nvme1n1". Paths with ".." are dropped, since they could point anywhere.
 */
export function normalizeShownList(entries: readonly string[]): string[] {
  const normalized: string[] = [];
  for (const raw of entries) {
    const entry = raw.trim();
    if (/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(entry)) normalized.push(entry);
    else if (entry.startsWith("/") && !entry.split("/").includes("..")) normalized.push(...normalizeMountList([entry]));
  }
  return [...new Set(normalized)];
}

/** "/tmp, nvme1n1" -> ["/tmp", "nvme1n1"]. */
export function parseShownList(text: string): string[] {
  return normalizeShownList(text.split(","));
}

export function formatMountList(paths: readonly string[]): string {
  return paths.join(", ");
}

/**
 * Whether one of a disk's mount points is exactly one of the hidden paths. Hiding "/scratch" leaves a
 * different disk mounted at "/scratch/project" listed, since disks often mount inside one another.
 */
export function isHiddenDisk(mounts: readonly string[], hidden: readonly string[]): boolean {
  return mounts.some((mount) => hidden.includes(mount));
}
