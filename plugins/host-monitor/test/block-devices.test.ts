import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import {
  classifyEntry,
  encodeDev,
  kernelName,
  parseDevNumber,
  readBlockDevices,
  unallocatedBytes,
  type BlockDevices,
} from "../server/block-devices";

const GiB = 1024 ** 3;
let sysfs: string;
let devices: BlockDevices;

function fakeDevice(name: string, files: Record<string, string>) {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(sysfs, name, file)), { recursive: true });
    writeFileSync(path.join(sysfs, name, file), `${text}\n`);
  }
}

before(() => {
  sysfs = mkdtempSync(path.join(os.tmpdir(), "host-monitor-sysfs-"));
  fakeDevice("sda", { dev: "8:0", size: String((100 * GiB) / 512) });
  fakeDevice("sda1", { dev: "8:1", size: String((60 * GiB) / 512) });
  fakeDevice("nvme1n1", { dev: "259:300", size: String((500 * GiB) / 512) });
  fakeDevice("dm-0", { dev: "253:0", size: String((40 * GiB) / 512), "dm/name": "vg-data" });
  // Not a device: no dev file.
  mkdirSync(path.join(sysfs, "stray"));
  devices = readBlockDevices(sysfs);
});

after(() => rmSync(sysfs, { recursive: true, force: true }));

test("encodes device numbers like stat()", () => {
  assert.equal(encodeDev(8, 1), 2049);
  assert.equal(encodeDev(253, 0), 64768);
  // Minors above 255 move to the high bits.
  assert.equal(encodeDev(259, 300), 44 + 259 * 256 + 1 * 1048576);
  assert.equal(parseDevNumber("8:1\n"), 2049);
  assert.equal(parseDevNumber("garbage"), null);
});

test("reads block devices from sysfs", () => {
  assert.deepEqual([...devices.keys()].sort(), ["dm-0", "nvme1n1", "sda", "sda1"]);
  assert.deepEqual(devices.get("dm-0"), { name: "dm-0", dev: 64768, sizeBytes: 40 * GiB, mapperName: "vg-data" });
  assert.equal(devices.get("sda")?.mapperName, null);
  assert.equal(readBlockDevices(path.join(sysfs, "missing")).size, 0);
});

test("resolves device paths and device-mapper names to kernel names", () => {
  assert.equal(kernelName("/dev/sda1", devices), "sda1");
  assert.equal(kernelName("sda1", devices), "sda1");
  assert.equal(kernelName("/dev/mapper/vg-data", devices), "dm-0");
  assert.equal(kernelName("/dev/dm-0", devices), "dm-0");
  assert.equal(kernelName("/dev/mapper/other", devices), null);
  assert.equal(kernelName("/dev/sdz", devices), null);
});

test("tells device entries from path entries", () => {
  assert.deepEqual(classifyEntry("nvme1n1", devices), { kind: "device", name: "nvme1n1" });
  assert.deepEqual(classifyEntry("/dev/nvme1n1", devices), { kind: "device", name: "nvme1n1" });
  assert.deepEqual(classifyEntry("/dev/mapper/vg-data", devices), { kind: "device", name: "dm-0" });
  assert.deepEqual(classifyEntry("/tmp", devices), { kind: "path", path: "/tmp" });
  assert.deepEqual(classifyEntry("/dev/shm", devices), { kind: "path", path: "/dev/shm" });
  // A path that happens to share a device's name is still a path.
  assert.deepEqual(classifyEntry("/sda", devices), { kind: "path", path: "/sda" });
  assert.equal(classifyEntry("sdz", devices), null);
});

test("unallocated space must exceed filesystem overhead", () => {
  assert.equal(unallocatedBytes(100 * GiB, 98 * GiB), 0);
  assert.equal(unallocatedBytes(100 * GiB, 60 * GiB), 40 * GiB);
  // Small devices: at least 1 GiB.
  assert.equal(unallocatedBytes(4 * GiB, 3.5 * GiB), 0);
});
