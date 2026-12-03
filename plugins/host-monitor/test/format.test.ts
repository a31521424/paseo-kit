import assert from "node:assert/strict";
import { test } from "node:test";
import { formatCores, formatDiskLabel, formatLoad, formatMounts, formatPressure } from "../client/format";

test("formats cores and pressure", () => {
  assert.equal(formatCores(1), "1 core");
  assert.equal(formatCores(2.5), "2.5 cores");
  assert.equal(formatCores(24), "24 cores");
  assert.equal(formatPressure([0, 1.234, 0.12]), "0.0% 1.2% 0.1%");
  assert.equal(formatLoad([0.5, 12.345, 3]), "0.50 12.35 3.00");
});

test("labels a disk with its mount points", () => {
  assert.equal(formatMounts(["/data"]), "/data");
  assert.equal(formatMounts(["/data", "/srv/app"]), "/data, /srv/app");
  assert.equal(formatMounts(["/data", "/srv/app", "/home/user", "/srv/app cache"]), "/data, /srv/app +2");
});

test("labels a listed device with its name and mount points", () => {
  assert.equal(formatDiskLabel({ mount: "/data", mounts: ["/data", "/srv/app"] }), "/data, /srv/app");
  assert.equal(formatDiskLabel({ name: "sda1", mount: "/data", mounts: ["/data"] }), "sda1 · /data");
  assert.equal(formatDiskLabel({ name: "nvme1n1", mount: "/dev/nvme1n1", mounts: [] }), "nvme1n1");
});
