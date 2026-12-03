import assert from "node:assert/strict";
import { test } from "node:test";
import { orderMounts, parseLocalMounts } from "../server/sampler";

const PROC_MOUNTS = [
  "overlay / overlay rw,relatime 0 0",
  "proc /proc proc rw,nosuid,nodev,noexec,relatime 0 0",
  "tmpfs /dev tmpfs rw,nosuid,size=65536k,mode=755 0 0",
  "/dev/sda1 /data ext4 rw,relatime 0 0",
  "/dev/sda1 /srv/app ext4 rw,relatime 0 0",
  "/dev/sda1 /srv/app\\040cache ext4 rw,relatime 0 0",
  "/dev/sda1 /home/user ext4 rw,relatime 0 0",
  "/dev/nvme0n1p1 /scratch xfs rw,relatime 0 0",
  "/dev/nvme0n1p1 /etc/hosts xfs rw,relatime 0 0",
  "/dev/nvme0n1p1 /etc/hostname xfs rw,relatime 0 0",
  "192.0.2.1:/export /mnt/nfs nfs4 rw,relatime 0 0",
  "/dev/loop3 /snap/core/1 squashfs ro,nodev 0 0",
  "tank/home /tank/home zfs rw,xattr 0 0",
].join("\n");

test("groups the mount points of each local device", () => {
  assert.deepEqual(parseLocalMounts(PROC_MOUNTS), [
    { device: "/dev/sda1", fsType: "ext4", mounts: ["/data", "/srv/app", "/srv/app cache", "/home/user"] },
    { device: "/dev/nvme0n1p1", fsType: "xfs", mounts: ["/scratch", "/etc/hosts", "/etc/hostname"] },
    { device: "tank/home", fsType: "zfs", mounts: ["/tank/home"] },
  ]);
});

test("orders mount points shortest first", () => {
  assert.deepEqual(orderMounts(["/srv/app", "/home/user", "/data"]), ["/data", "/srv/app", "/home/user"]);
});
