import assert from "node:assert/strict";
import { test } from "node:test";
import type { BlockDevice } from "../server/block-devices";
import { fsTypeAt, mergeListed, type DiskReading, type PathReading } from "../server/disks";

const GiB = 1024 ** 3;

const PROC_MOUNTS = [
  "overlay / overlay rw 0 0",
  "/dev/sda1 /data ext4 rw 0 0",
  "/dev/sda1 /srv/app ext4 rw 0 0",
  "192.0.2.1:/export /mnt/nfs nfs4 rw 0 0",
  "tmpfs /mnt/nfs/cache tmpfs rw 0 0",
].join("\n");

function detected(overrides: Partial<DiskReading>): DiskReading {
  return {
    mount: "/data",
    mounts: ["/data", "/srv/app"],
    allMounts: ["/data", "/srv/app"],
    device: "/dev/sda1",
    fsType: "ext4",
    totalBytes: 50 * GiB,
    usedBytes: 10 * GiB,
    availableBytes: 40 * GiB,
    pinned: false,
    dev: 2049,
    kernel: "sda1",
    ...overrides,
  };
}

function listedPath(path: string, dev: number, fsType = "overlay"): PathReading {
  return { path, dev, fsType, totalBytes: 20 * GiB, usedBytes: 5 * GiB, availableBytes: 15 * GiB };
}

const sda1: BlockDevice = { name: "sda1", dev: 2049, sizeBytes: 100 * GiB, mapperName: null };
const nvme1n1: BlockDevice = { name: "nvme1n1", dev: 66316, sizeBytes: 500 * GiB, mapperName: null };

test("finds the filesystem type of the longest containing mount point", () => {
  assert.equal(fsTypeAt("/tmp", PROC_MOUNTS), "overlay");
  assert.equal(fsTypeAt("/mnt/nfs/projects", PROC_MOUNTS), "nfs4");
  assert.equal(fsTypeAt("/mnt/nfs/cache", PROC_MOUNTS), "tmpfs");
  assert.equal(fsTypeAt("/mnt/nfsx", PROC_MOUNTS), "overlay");
});

test("without listed entries the detected disks stay as they are", () => {
  assert.deepEqual(mergeListed([detected({})], [], []), [detected({})]);
});

test("a listed device joins the row mounted from it and shows unallocated space", () => {
  const [row, ...rest] = mergeListed([detected({})], [sda1], []);
  assert.equal(rest.length, 0);
  assert.equal(row?.name, "sda1");
  assert.equal(row?.pinned, true);
  assert.equal(row?.capacityBytes, 100 * GiB);
});

test("a listed device is matched by device number when mounted under another name", () => {
  const rows = mergeListed([detected({ device: "/dev/root", kernel: null })], [sda1], []);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.name, "sda1");
});

test("a listed device that is not mounted gets a row with its size only", () => {
  const rows = mergeListed([detected({})], [nvme1n1], []);
  assert.equal(rows.length, 2);
  const row = rows.find((candidate) => candidate.name === "nvme1n1");
  assert.equal(row?.mounted, false);
  assert.equal(row?.mount, "/dev/nvme1n1");
  assert.equal(row?.capacityBytes, 500 * GiB);
  assert.equal(row?.usedBytes, 0);
});

test("a listed path on a shown disk joins its row and leads the label", () => {
  const rows = mergeListed([detected({})], [], [listedPath("/srv/app/cache", 2049, "ext4")]);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0]?.mounts, ["/srv/app/cache", "/data", "/srv/app"]);
  assert.equal(rows[0]?.mount, "/srv/app/cache");
  assert.equal(rows[0]?.pinned, true);
  // A listed mount point the row already had moves to the front.
  assert.deepEqual(mergeListed([detected({})], [], [listedPath("/srv/app", 2049)])[0]?.mounts, ["/srv/app", "/data"]);
});

test("listed paths on another filesystem share one new row", () => {
  const rows = mergeListed([detected({})], [], [listedPath("/tmp", 50), listedPath("/var/tmp", 50)]);
  assert.equal(rows.length, 2);
  const row = rows.find((candidate) => candidate.dev === 50);
  assert.deepEqual(row?.mounts, ["/var/tmp", "/tmp"]);
  assert.equal(row?.fsType, "overlay");
  assert.equal(row?.totalBytes, 20 * GiB);
});
