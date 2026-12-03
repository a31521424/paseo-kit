import assert from "node:assert/strict";
import { test } from "node:test";
import { cpuTimesPercent } from "../server/sampler";

test("host CPU percent is the busy share of CPU time between two readings", () => {
  assert.equal(cpuTimesPercent({ idle: 100, total: 200 }, { idle: 175, total: 300 }), 25);
  assert.equal(cpuTimesPercent({ idle: 100, total: 200 }, { idle: 100, total: 300 }), 100);
  // No time passed, or the counters went back.
  assert.equal(cpuTimesPercent({ idle: 100, total: 200 }, { idle: 100, total: 200 }), 0);
  assert.equal(cpuTimesPercent({ idle: 100, total: 200 }, { idle: 150, total: 150 }), 0);
});
