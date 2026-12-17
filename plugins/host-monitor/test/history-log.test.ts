import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createHistoryLog, csvRow, HEADER, localTimestamp, type Reading } from "../server/history-log";
import { startSampler } from "../server/sampler";
import { DEFAULT_RECORDING, type RecordingValues } from "../shared/recording";

const GIB = 1024 ** 3;

function reading(at: number, hasNetwork = true): Reading {
  return {
    sample: { at, cpuPercent: 4.04, memoryPercent: 25, rxBytesPerSec: 1200.4, txBytesPerSec: 300,
      cpuTemperatureCelsius: null, gpuPercent: 65, gpuWatts: 181.4, gpuTemperatureCelsius: 62, vramPercent: 50 },
    memory: { totalBytes: 64 * GIB, usedBytes: 16 * GIB, cachedBytes: null, pressure: null },
    gpus: [
      { name: "GPU", utilizationPercent: 65, powerWatts: 181.4, powerLimitWatts: 300,
        memoryUsedBytes: 8 * GIB, memoryTotalBytes: 16 * GIB, temperatureCelsius: 62 },
    ],
    disks: [
      { mount: "/", device: "a", fsType: "ext4", totalBytes: 100 * GIB, usedBytes: 40 * GIB, availableBytes: 60 * GIB },
    ],
    hasNetwork,
  };
}

function recorder(dir: string, values: Partial<RecordingValues> = {}) {
  const log = createHistoryLog(dir);
  log.configure({ ...DEFAULT_RECORDING, enabled: true, ...values });
  return log;
}

async function withDir(check: (dir: string) => Promise<void>) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "host-monitor-log-"));
  try {
    await check(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("the timestamp is local time and names the same moment", () => {
  const at = new Date(2026, 11, 16, 14, 3, 22).getTime();
  assert.match(localTimestamp(at), /^2026-12-16T14:03:22[+-]\d{2}:\d{2}$/);
  assert.equal(Date.parse(localTimestamp(at)), at);
});

test("a row holds the readings; what the host does not report is empty, not zero", () => {
  const at = Date.now();
  const time = localTimestamp(at);
  assert.equal(csvRow(reading(at)), `${time},4.0,16384,65536,40960,102400,1200,300,,65,62,8192,16384,181.4\n`);
  assert.equal(csvRow({ ...reading(at, false), disks: [], gpus: [] }), `${time},4.0,16384,65536,,,,,,65,62,,,181.4\n`);
});

test("a figure turned off leaves its columns empty and the others in place", () => {
  const at = Date.now();
  assert.equal(csvRow(reading(at), ["cpu", "disk", "gpuPower"]), `${localTimestamp(at)},,16384,65536,,,1200,300,,65,62,8192,16384,\n`);
});

test("records nothing and deletes nothing until it is turned on", async () => {
  assert.equal(DEFAULT_RECORDING.enabled, false);
  await withDir(async (dir) => {
    writeFileSync(path.join(dir, "host-2020-01-01.csv"), "x\n");
    await createHistoryLog(dir).write(reading(Date.now()));
    assert.deepEqual(readdirSync(dir), ["host-2020-01-01.csv"]);
  });
});

test("a shorter retention applies at the next reading; turning recording off stops it", async () => {
  await withDir(async (dir) => {
    const at = new Date(2026, 11, 16, 12).getTime();
    const log = recorder(dir);
    writeFileSync(path.join(dir, "host-2026-12-14.csv"), HEADER);
    writeFileSync(path.join(dir, "host-2026-12-15.csv"), HEADER);
    await log.write(reading(at));
    assert.equal(readdirSync(dir).length, 3);
    log.configure({ ...DEFAULT_RECORDING, enabled: true, keepDays: 2 });
    await log.write(reading(at + 2000));
    assert.deepEqual(readdirSync(dir).sort(), ["host-2026-12-15.csv", "host-2026-12-16.csv"]);
    const before = readFileSync(path.join(dir, "host-2026-12-16.csv"), "utf8");
    log.configure({ ...DEFAULT_RECORDING, keepDays: 1 });
    await log.write(reading(at + 4000));
    assert.equal(readFileSync(path.join(dir, "host-2026-12-16.csv"), "utf8"), before);
    assert.equal(readdirSync(dir).length, 2);
  });
});

test("a file with other columns stays, the day goes on in a second one", async () => {
  await withDir(async (dir) => {
    const at = new Date(2026, 11, 16, 12).getTime();
    const old = path.join(dir, "host-2026-12-16.csv");
    writeFileSync(old, "time,cpu_percent\na,1\n");
    await recorder(dir).write(reading(at));
    await recorder(dir).write(reading(at + 2000));
    assert.equal(readFileSync(old, "utf8"), "time,cpu_percent\na,1\n");
    const second = readFileSync(path.join(dir, "host-2026-12-16-2.csv"), "utf8");
    assert.equal(second, HEADER + csvRow(reading(at)) + csvRow(reading(at + 2000)));
    // It ages out like any other.
    await recorder(dir, { keepDays: 1 }).write(reading(at + 86_400_000));
    assert.deepEqual(readdirSync(dir), ["host-2026-12-17.csv"]);
  });
});

test("one header per file, also after a reload, and a new file each day", async () => {
  await withDir(async (dir) => {
    const day = new Date(2026, 11, 16, 12).getTime();
    await recorder(dir).write(reading(day));
    const log = recorder(dir);
    await log.write(reading(day + 2000));
    await log.write(reading(day + 86_400_000));
    assert.deepEqual(readdirSync(dir).sort(), ["host-2026-12-16.csv", "host-2026-12-17.csv"]);
    const lines = readFileSync(path.join(dir, "host-2026-12-16.csv"), "utf8").trim().split("\n");
    assert.equal(lines.length, 3);
    assert.match(lines[0] ?? "", /^time,cpu_percent,/);
    assert.equal(lines[0]?.split(",").length, lines[1]?.split(",").length);
  });
});

test("keeps 14 days and leaves other files alone", async () => {
  await withDir(async (dir) => {
    for (const name of ["host-2026-12-02.csv", "host-2026-12-03.csv", "notes-2020-01-01.csv"]) {
      writeFileSync(path.join(dir, name), "x\n");
    }
    await recorder(dir).write(reading(new Date(2026, 11, 16, 12).getTime()));
    assert.deepEqual(readdirSync(dir).sort(), ["host-2026-12-03.csv", "host-2026-12-16.csv", "notes-2020-01-01.csv"]);
  });
});

test("the clock change does not cost a day", async () => {
  await withDir(async (dir) => {
    // 13 calendar days back from 23:30 on Nov 5 is Oct 23; in Europe the clocks change in between.
    for (const name of ["host-2026-10-22.csv", "host-2026-10-23.csv"]) writeFileSync(path.join(dir, name), "x\n");
    await recorder(dir).write(reading(new Date(2026, 10, 5, 23, 30).getTime()));
    assert.deepEqual(readdirSync(dir).sort(), ["host-2026-10-23.csv", "host-2026-11-05.csv"]);
  });
});

test("an unfinished row or header is dropped, not continued", async () => {
  await withDir(async (dir) => {
    const at = new Date(2026, 11, 16, 12).getTime();
    const file = path.join(dir, "host-2026-12-16.csv");
    await recorder(dir).write(reading(at));
    const whole = readFileSync(file, "utf8");
    writeFileSync(file, `${whole}2026-12-16T12:00:02+01:00,4.0,98.0,163`);
    await recorder(dir).write(reading(at + 4000));
    assert.equal(readFileSync(file, "utf8"), whole + csvRow(reading(at + 4000)));
    writeFileSync(file, "time,cpu_per");
    await recorder(dir).write(reading(at));
    assert.equal(readFileSync(file, "utf8"), whole);
  });
});

test("a folder that cannot be written does not reject", async (t) => {
  t.mock.method(console, "error", () => {});
  await withDir(async (dir) => {
    const blocked = path.join(dir, "file");
    writeFileSync(blocked, "");
    await recorder(blocked).write(reading(Date.now()));
  });
});

test("the sampler hands each reading on", async () => {
  const readings: Reading[] = [];
  const sampler = startSampler({ readGpus: async () => [], onReading: (next) => readings.push(next) });
  try {
    const stats = await sampler.read();
    assert.equal(readings.length, 1);
    assert.equal(readings[0]?.sample.at, stats.current.at);
  } finally {
    sampler.stop();
  }
});
