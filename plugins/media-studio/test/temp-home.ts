// Import this before anything from ../server: the plugin takes its cache folder from the
// environment when its modules load, and tests must not touch the real one.
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const temp = mkdtempSync(path.join(os.tmpdir(), "media-studio-test-"));
export const home = path.join(temp, "home");
/** SSH alias of a pretend host: its `ssh` runs the command on this machine. */
export const FAKE_HOST = "fakebox";

const bin = path.join(temp, "bin");
mkdirSync(path.join(home, ".ssh"), { recursive: true });
mkdirSync(bin);
writeFileSync(path.join(home, ".ssh", "config"), `Host ${FAKE_HOST}\n`);
writeFileSync(
  path.join(bin, "ssh"),
  ["#!/bin/sh", 'for arg in "$@"; do [ "$arg" = "-O" ] && exit 0; done', 'while [ $# -gt 0 ] && [ "$1" != "--" ]; do shift; done', "shift", 'exec sh -c "$*"', ""].join("\n"),
);
chmodSync(path.join(bin, "ssh"), 0o755);

process.env.HOME = home;
process.env.TMPDIR = temp;
process.env.PATH = `${bin}${path.delimiter}${process.env.PATH ?? ""}`;
delete process.env.XDG_CACHE_HOME;

process.on("exit", () => rmSync(temp, { recursive: true, force: true }));
