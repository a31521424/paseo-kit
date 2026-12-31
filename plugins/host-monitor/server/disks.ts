import type { DiskUsage } from "../shared/stats";
import { unallocatedBytes, type BlockDevice } from "./block-devices";

// The disk rows: auto-detected local disks, plus the devices and paths listed in the settings,
// one row per device.

export interface DiskReading extends DiskUsage {
  /** Every mount point of the device, files included; the hidden list matches against these. */
  allMounts: string[];
  /** Listed in the settings, so never hidden. */
  pinned: boolean;
  /** The filesystem's device number from stat(); null when unknown. */
  dev: number | null;
  /** The kernel name of the device it is mounted from, when that is a block device here. */
  kernel: string | null;
}

/** A listed path and the filesystem it is on. */
export interface PathReading {
  path: string;
  dev: number;
  fsType: string;
  totalBytes: number;
  usedBytes: number;
  availableBytes: number;
}

/** /proc/mounts writes spaces and other awkward characters as octal escapes, e.g. "\040". */
export function unescapeMountField(field: string): string {
  return field.replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(parseInt(octal, 8)));
}

/**
 * The filesystem type at a path: that of the /proc/mounts entry with the longest mount point
 * containing it. Of several entries at one mount point, the last one mounted wins.
 */
export function fsTypeAt(target: string, procMounts: string): string {
  let best = { length: -1, fsType: "" };
  for (const line of procMounts.split("\n")) {
    const [, mount, fsType] = line.split(" ").map(unescapeMountField);
    if (!mount || !fsType) continue;
    const contains = mount === "/" || target === mount || target.startsWith(`${mount}/`);
    if (contains && mount.length >= best.length) best = { length: mount.length, fsType };
  }
  return best.fsType;
}

/**
 * Adds the listed devices and paths to the auto-detected disks without repeating a device. A
 * listed device joins the row mounted from it (by kernel name, or by device number for a
 * filesystem mounted under another name) or becomes a row of its own showing only its size. A
 * listed path joins the row of the filesystem it is on, or becomes a row of its own.
 */
export function mergeListed(
  detected: readonly DiskReading[],
  devices: readonly BlockDevice[],
  paths: readonly PathReading[],
): DiskReading[] {
  const rows = detected.map((row) => ({ ...row, mounts: [...(row.mounts ?? [row.mount])] }));
  for (const device of devices) {
    const row = rows.find((candidate) => candidate.kernel === device.name || candidate.dev === device.dev);
    if (row) {
      row.pinned = true;
      row.name = device.name;
      if (unallocatedBytes(device.sizeBytes, row.totalBytes) > 0) row.capacityBytes = device.sizeBytes;
      continue;
    }
    rows.push({
      mount: "",
      mounts: [],
      allMounts: [],
      name: device.name,
      device: `/dev/${device.name}`,
      fsType: "",
      totalBytes: device.sizeBytes,
      usedBytes: 0,
      availableBytes: 0,
      capacityBytes: device.sizeBytes,
      mounted: false,
      pinned: true,
      dev: device.dev,
      kernel: device.name,
    });
  }
  for (const listed of paths) {
    const row = rows.find((candidate) => candidate.dev === listed.dev);
    if (row) {
      row.pinned = true;
      // The listed path leads the label: it is the one the user asked for.
      row.mounts = [listed.path, ...row.mounts.filter((mount) => mount !== listed.path)];
      continue;
    }
    rows.push({
      mount: listed.path,
      mounts: [listed.path],
      allMounts: [listed.path],
      device: "",
      fsType: listed.fsType,
      totalBytes: listed.totalBytes,
      usedBytes: listed.usedBytes,
      availableBytes: listed.availableBytes,
      pinned: true,
      dev: listed.dev,
      kernel: null,
    });
  }
  // An unmounted device has no mount point; its name stands in for one.
  return rows
    .map((row) => ({ ...row, mount: row.mounts[0] ?? `/dev/${row.name ?? ""}` }))
    .sort((a, b) => a.mount.localeCompare(b.mount));
}
