import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

// Linux block devices as /sys/class/block lists them, so a disk listed in the settings by name
// (sda, nvme1n1, /dev/mapper/vg-data) can be found even where /dev holds no device nodes, as in
// most containers.

const SYS_BLOCK = "/sys/class/block";
// sysfs `size` counts 512-byte sectors whatever the device's own block size.
const SECTOR_BYTES = 512;
// Filesystems keep some of the device for metadata and journals; only a larger gap is shown.
const MIN_UNALLOCATED_SHARE = 0.05;
const MIN_UNALLOCATED_BYTES = 1024 ** 3;

export interface BlockDevice {
  /** Kernel name, such as "sda1" or "dm-0". */
  name: string;
  /** Device number as stat() reports it in `dev` for files on the device. */
  dev: number;
  sizeBytes: number;
  /** Device-mapper devices only: the name under /dev/mapper, such as "vg-data". */
  mapperName: string | null;
}

export type BlockDevices = ReadonlyMap<string, BlockDevice>;

/** A settings entry: a whole block device by kernel name, or a path to show the filesystem of. */
export type ShownEntry = { kind: "device"; name: string } | { kind: "path"; path: string };

/** Linux's encoding of a device number, the one stat() returns: new_encode_dev in the kernel. */
export function encodeDev(major: number, minor: number): number {
  return (minor & 0xff) + major * 256 + Math.floor(minor / 256) * 1048576;
}

/** "259:12", the `dev` file of a sysfs block device, as a stat() device number. */
export function parseDevNumber(text: string): number | null {
  const match = /^(\d+):(\d+)$/.exec(text.trim());
  return match ? encodeDev(Number(match[1]), Number(match[2])) : null;
}

/**
 * The kernel name behind a device path or name: "/dev/sda1" and "sda1" are "sda1", and
 * "/dev/mapper/vg-data" is the dm-N device whose dm/name is "vg-data". Null for anything that is
 * not a block device here.
 */
export function kernelName(source: string, devices: BlockDevices): string | null {
  const mapper = /^\/dev\/mapper\/(.+)$/.exec(source);
  if (mapper) {
    for (const device of devices.values()) if (device.mapperName === mapper[1]) return device.name;
    return null;
  }
  const name = source.startsWith("/dev/") ? source.slice("/dev/".length) : source;
  return devices.has(name) ? name : null;
}

/**
 * A device when the entry names a block device ("nvme1n1", "/dev/nvme1n1", "/dev/mapper/vg-data"),
 * otherwise a path. A bare name that is no device here is dropped.
 */
export function classifyEntry(entry: string, devices: BlockDevices): ShownEntry | null {
  const name = kernelName(entry, devices);
  if (name !== null && (entry.startsWith("/dev/") || !entry.startsWith("/"))) return { kind: "device", name };
  return entry.startsWith("/") ? { kind: "path", path: entry } : null;
}

/** Device space outside the filesystem on it, when clearly more than filesystem overhead; else 0. */
export function unallocatedBytes(capacityBytes: number, filesystemBytes: number): number {
  const gap = capacityBytes - filesystemBytes;
  return gap > Math.max(capacityBytes * MIN_UNALLOCATED_SHARE, MIN_UNALLOCATED_BYTES) ? gap : 0;
}

function readSysFile(root: string, name: string, file: string): string | null {
  try {
    return readFileSync(path.join(root, name, file), "utf8").trim();
  } catch {
    return null;
  }
}

/** Every block device in /sys/class/block; empty where there is no sysfs (other systems). Tests pass a fake root. */
export function readBlockDevices(root: string = SYS_BLOCK): BlockDevices {
  const devices = new Map<string, BlockDevice>();
  let names: string[] = [];
  try {
    names = readdirSync(root);
  } catch {
    return devices;
  }
  for (const name of names) {
    const dev = parseDevNumber(readSysFile(root, name, "dev") ?? "");
    const sectors = Number(readSysFile(root, name, "size"));
    if (dev === null || !Number.isFinite(sectors)) continue;
    const mapperName = name.startsWith("dm-") ? readSysFile(root, name, "dm/name") : null;
    devices.set(name, { name, dev, sizeBytes: sectors * SECTOR_BYTES, mapperName: mapperName || null });
  }
  return devices;
}
