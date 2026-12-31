import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import {
  IGNORED_INTERFACE,
  cpuTimesPercent,
  parsePerflibCounterMap,
  parseTypeperfHeader,
  parseTypeperfRow,
  startWindowsNetwork,
  type WindowsNetworkOptions,
} from "../server/sampler";

class FakeChildProcess extends EventEmitter {
  stdout = new PassThrough();
  killed = false;

  kill() {
    this.killed = true;
    this.stdout.end();
    this.emit("exit", null, "SIGTERM");
    return true;
  }
}

function createFakeSpawner() {
  const calls: Array<{ command: string; args: readonly string[]; proc: FakeChildProcess }> = [];
  const spawnProcess = ((command: string, args: readonly string[]) => {
    const proc = new FakeChildProcess();
    calls.push({ command, args, proc });
    return proc as unknown as ChildProcess;
  }) as unknown as NonNullable<WindowsNetworkOptions["spawnProcess"]>;
  return { calls, spawnProcess };
}

test("parseTypeperfHeader filters virtual adapters and pairs rx/tx columns", () => {
  const header = [
    "(PDH-CSV 4.0)",
    "\\\\HOST\\Network Interface(Realtek PCIe 2.5GbE Family Controller)\\Bytes Received/sec",
    "\\\\HOST\\Network Interface(Hyper-V Virtual Ethernet Adapter #2)\\Bytes Received/sec",
    "\\\\HOST\\Network Interface(MediaTek Wi-Fi 6E)\\Bytes Received/sec",
    "\\\\HOST\\Network Interface(Realtek PCIe 2.5GbE Family Controller)\\Bytes Sent/sec",
    "\\\\HOST\\Network Interface(Hyper-V Virtual Ethernet Adapter #2)\\Bytes Sent/sec",
    "\\\\HOST\\Network Interface(MediaTek Wi-Fi 6E)\\Bytes Sent/sec",
  ]
    .map((field) => `"${field}"`)
    .join(",");

  const columns = parseTypeperfHeader(`\uFEFF${header}\r\n`);
  assert.deepEqual(columns, { rx: [1, 3], tx: [4, 6] });
});

test("parseTypeperfHeader keeps all columns when every interface matches virtual filter", () => {
  const header = [
    "(PDH-CSV 4.0)",
    "\\\\VM\\Network Interface(Microsoft Hyper-V Network Adapter)\\Bytes Received/sec",
    "\\\\VM\\Network Interface(Microsoft Hyper-V Network Adapter)\\Bytes Sent/sec",
  ]
    .map((field) => `"${field}"`)
    .join(",");

  assert.deepEqual(parseTypeperfHeader(header), { rx: [1], tx: [2] });
});

test("parseTypeperfHeader rejects non-header and error lines", () => {
  assert.equal(parseTypeperfHeader(""), null);
  assert.equal(parseTypeperfHeader("Error: No valid counters."), null);
  assert.equal(parseTypeperfHeader('"12/19/2026 20:27:06.274","123.4","56.7"'), null);
});

test("parseTypeperfRow sums finite positive rates and ignores blanks or -1", () => {
  const columns = { rx: [1, 2], tx: [3, 4] };
  const row = '"12/19/2026 20:27:06.274","1250.5","","-1","800.25"';
  assert.deepEqual(parseTypeperfRow(row, columns), { rx: 1250.5, tx: 800.25 });
  assert.equal(parseTypeperfRow("Exiting, please wait...", columns), null);
});

test("parsePerflibCounterMap builds localized typeperf paths", () => {
  assert.deepEqual(
    parsePerflibCounterMap('{"510":"网络接口","264":"每秒接收字节数","506":"每秒发送字节数"}'),
    ["\\网络接口(*)\\每秒接收字节数", "\\网络接口(*)\\每秒发送字节数"],
  );
  assert.equal(parsePerflibCounterMap('{"510":"网络接口"}'), null);
  assert.equal(parsePerflibCounterMap("not json"), null);
});

test("startWindowsNetwork streams rates, averages multiple rows per tick, and holds last rate", async () => {
  const { calls, spawnProcess } = createFakeSpawner();
  const net = startWindowsNetwork({ spawnProcess, sampleIntervalMs: 2000 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.command, "typeperf");
  assert.equal(net.read(), null);

  const proc = calls[0]!.proc;
  proc.stdout.write(
    '"(PDH-CSV 4.0)","\\\\HOST\\Network Interface(Realtek)\\Bytes Received/sec","\\\\HOST\\Network Interface(Realtek)\\Bytes Sent/sec"\r\n',
  );
  proc.stdout.write('"12/19/2026 20:27:06.000","1000.0","400.0"\r\n');
  proc.stdout.write('"12/19/2026 20:27:08.000","3000.0","800.0"\r\n');
  await new Promise((resolve) => setTimeout(resolve, 20));

  const first = net.read();
  assert.ok(first && first.kind === "rates");
  assert.equal(first.rxBytesPerSec, 2000);
  assert.equal(first.txBytesPerSec, 600);
  assert.ok(first.rxTotal > 0);
  assert.ok(first.txTotal > 0);

  // If no new row arrived before the next tick, hold the last measured rate instead of flickering to 0.
  const held = net.read();
  assert.ok(held && held.kind === "rates");
  assert.equal(held.rxBytesPerSec, 2000);
  assert.equal(held.txBytesPerSec, 600);

  net.stop();
  assert.equal(proc.killed, true);
});

test("startWindowsNetwork falls back to localized Perflib counters when English header fails", async () => {
  const { calls, spawnProcess } = createFakeSpawner();
  const net = startWindowsNetwork({
    spawnProcess,
    resolveLocalizedCounters: async () => [
      "\\网络接口(*)\\每秒接收字节数",
      "\\网络接口(*)\\每秒发送字节数",
    ],
  });
  assert.equal(calls.length, 1);

  // Simulate non-English Windows rejecting English counter names before printing any CSV header.
  calls[0]!.proc.stdout.end("错误: 没有有效的计数器。\r\n");
  calls[0]!.proc.emit("exit", 1, null);

  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1]!.args.slice(0, 2), [
    "\\网络接口(*)\\每秒接收字节数",
    "\\网络接口(*)\\每秒发送字节数",
  ]);

  calls[1]!.proc.stdout.write(
    '"(PDH-CSV 4.0)","\\\\HOST\\网络接口(Realtek)\\每秒接收字节数","\\\\HOST\\网络接口(Realtek)\\每秒发送字节数"\r\n',
  );
  calls[1]!.proc.stdout.write('"2026/12/19 20:27:06.000","512.0","256.0"\r\n');
  await new Promise((resolve) => setTimeout(resolve, 20));

  const reading = net.read();
  assert.ok(reading && reading.kind === "rates");
  assert.equal(reading.rxBytesPerSec, 512);
  assert.equal(reading.txBytesPerSec, 256);

  net.stop();
  assert.equal(calls[1]!.proc.killed, true);
});

test("IGNORED_INTERFACE skips virtual interfaces and tunnels, not physical ones", () => {
  for (const name of ["lo", "veth1a2b", "docker0", "br-5f43", "virbr0", "tailscale0", "wg0", "tun0", "tap0", "ztabc123"]) {
    assert.ok(IGNORED_INTERFACE.test(name), name);
  }
  for (const name of ["eth0", "enp3s0", "ens18", "wlan0", "wlp2s0", "wwan0", "bond0", "br0"]) {
    assert.ok(!IGNORED_INTERFACE.test(name), name);
  }
});

test("host CPU percent is the busy share of CPU time between two readings", () => {
  assert.equal(cpuTimesPercent({ idle: 100, total: 200 }, { idle: 175, total: 300 }), 25);
  assert.equal(cpuTimesPercent({ idle: 100, total: 200 }, { idle: 100, total: 300 }), 100);
  // No time passed, or the counters went back.
  assert.equal(cpuTimesPercent({ idle: 100, total: 200 }, { idle: 100, total: 200 }), 0);
  assert.equal(cpuTimesPercent({ idle: 100, total: 200 }, { idle: 150, total: 150 }), 0);
});
