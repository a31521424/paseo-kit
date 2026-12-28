import assert from "node:assert/strict";
import { test } from "node:test";
import {
  cgroupCpuPercent,
  cgroupLineage,
  isContainer,
  parseCgroupPath,
  parseCpuList,
  parseCpuMax,
  parseKeyedValues,
  parseMemoryMax,
  parsePressure,
  parseStartTime,
  readCgroupCpuUsage,
  readCgroupLimits,
  readCgroupMemoryUsed,
  readContainerUptime,
  type ReadText,
} from "../server/cgroup";

const GiB = 1024 ** 3;
// A machine far larger than the container running on it.
const HOST = { cpus: 64, memoryBytes: 512 * GiB };

function fakeFiles(files: Record<string, string>): ReadText {
  return (file) => files[file] ?? null;
}

test("finds the unified cgroup of the process", () => {
  assert.equal(parseCgroupPath("0::/\n"), "/");
  assert.equal(parseCgroupPath("0::/system.slice/app.service\n"), "/system.slice/app.service");
  // Hybrid hierarchy: v1 controllers plus the unified entry.
  assert.equal(parseCgroupPath("12:cpu,cpuacct:/app\n1:name=systemd:/app\n0::/app\n"), "/app");
  // cgroup v1 alone.
  assert.equal(parseCgroupPath("4:memory:/app\n3:cpu,cpuacct:/app\n"), null);
  // Outside the tree this process can see.
  assert.equal(parseCgroupPath("0::/../sibling\n"), null);
});

test("a limited systemd service is not a container", () => {
  const hostNamespace = fakeFiles({ "/proc/self/ns/cgroup": "cgroup:[4026531835]" });
  const ownNamespace = fakeFiles({ "/proc/self/ns/cgroup": "cgroup:[4026664422]" });
  const none = fakeFiles({});
  const service = "/user.slice/user-1000.slice/user@1000.service/app.slice/paseo.service";
  assert.equal(isContainer(service, none, hostNamespace), false);
  // A kernel or sandbox that hides the namespace says nothing either way.
  assert.equal(isContainer(service, none, none), false);
  assert.equal(isContainer("/", none, ownNamespace), true);
  // Containers sharing the host's cgroup namespace. Docker's marker file is empty.
  assert.equal(isContainer("/system.slice/docker-abc.scope", fakeFiles({ "/.dockerenv": "" }), hostNamespace), true);
  assert.equal(isContainer("/machine.slice/libpod-abc.scope", fakeFiles({ "/run/.containerenv": "" }), hostNamespace), true);
  assert.equal(isContainer("/kubepods.slice/kubepods-burstable.slice/cri-containerd-abc.scope", none, hostNamespace), true);
  assert.equal(isContainer("/kubelet.slice/kubelet-kubepods.slice/abc", none, hostNamespace), true);
});

test("lists a cgroup and its parents", () => {
  assert.deepEqual(cgroupLineage("/"), ["/"]);
  assert.deepEqual(cgroupLineage("/a/b"), ["/a/b", "/a", "/"]);
});

test("reads cpu.max as cores", () => {
  assert.equal(parseCpuMax("800000 100000\n"), 8);
  assert.equal(parseCpuMax("250000 100000\n"), 2.5);
  assert.equal(parseCpuMax("50000 100000\n"), 0.5);
  assert.equal(parseCpuMax("max 100000\n"), null);
  assert.equal(parseCpuMax(""), null);
});

test("counts the CPUs of a cpuset", () => {
  assert.equal(parseCpuList("0-3\n"), 4);
  assert.equal(parseCpuList("0-3,8,10-11\n"), 7);
  assert.equal(parseCpuList("5"), 1);
  assert.equal(parseCpuList("\n"), null);
  assert.equal(parseCpuList("0-3,x"), null);
});

test("reads memory.max", () => {
  assert.equal(parseMemoryMax("34359738368\n"), 32 * GiB);
  assert.equal(parseMemoryMax("max\n"), null);
});

test("reads keyed files", () => {
  const stat = parseKeyedValues("usage_usec 123456789\nuser_usec 100000000\nnr_periods 4242\n");
  assert.equal(stat.get("usage_usec"), 123456789);
  assert.equal(stat.get("nr_periods"), 4242);
  assert.equal(stat.get("missing"), undefined);
});

test("reads the some line of a pressure file", () => {
  const text = "some avg10=1.50 avg60=0.12 avg300=0.13 total=1234567\nfull avg10=0.00 avg60=0.12 avg300=0.12 total=1200000\n";
  assert.deepEqual(parsePressure(text), [1.5, 0.12, 0.13]);
  assert.equal(parsePressure("full avg10=0.00 avg60=0.00 avg300=0.00 total=0\n"), null);
});

test("reads a process start time even with spaces and parentheses in its name", () => {
  const fields = Array.from({ length: 50 }, (_, index) => String(index + 3));
  fields[0] = "S";
  fields[19] = "12345678";
  assert.equal(parseStartTime(`1 (my (odd) init) ${fields.join(" ")}`), 123456.78);
  assert.equal(parseStartTime("garbage"), null);
});

test("CPU percent is usage against the cores the container may use", () => {
  // 2 s at a 2.5-core limit is 5 CPU-seconds; 2.5 of them is half.
  assert.equal(cgroupCpuPercent(2_500_000, 2000, 2.5), 50);
  assert.equal(cgroupCpuPercent(10_000_000, 2000, 2.5), 100);
  assert.equal(cgroupCpuPercent(-5, 2000, 2.5), 0);
  assert.equal(cgroupCpuPercent(1000, 0, 2.5), 0);
});

test("a container with its own cgroup namespace reads its limits at the root", () => {
  const read = fakeFiles({
    "/sys/fs/cgroup/cpu.max": "800000 100000\n",
    "/sys/fs/cgroup/memory.max": "34359738368\n",
    "/sys/fs/cgroup/cpuset.cpus.effective": "0-63\n",
  });
  assert.deepEqual(readCgroupLimits("/", HOST, read), {
    cpu: { dir: "/", cores: 8 },
    memory: { dir: "/", limitBytes: 32 * GiB },
  });
});

test("no limit, or one as large as the host, keeps the host figures", () => {
  const read = fakeFiles({
    "/sys/fs/cgroup/app/cpu.max": "max 100000\n",
    "/sys/fs/cgroup/app/memory.max": String(1024 * GiB),
    "/sys/fs/cgroup/app/cpuset.cpus.effective": "0-63\n",
  });
  assert.deepEqual(readCgroupLimits("/app", HOST, read), { cpu: null, memory: null });
});

test("the tightest limit wins, wherever it is set", () => {
  const read = fakeFiles({
    "/sys/fs/cgroup/pod/cpu.max": "400000 100000\n",
    "/sys/fs/cgroup/pod/memory.max": String(8 * GiB),
    "/sys/fs/cgroup/pod/app/cpu.max": "max 100000\n",
    "/sys/fs/cgroup/pod/app/memory.max": String(16 * GiB),
    "/sys/fs/cgroup/pod/app/cpuset.cpus.effective": "0-7\n",
  });
  assert.deepEqual(readCgroupLimits("/pod/app", HOST, read), {
    cpu: { dir: "/pod", cores: 4 },
    memory: { dir: "/pod", limitBytes: 8 * GiB },
  });
});

test("a container pinned to some CPUs is limited to them", () => {
  const read = fakeFiles({ "/sys/fs/cgroup/app/cpuset.cpus.effective": "0-7\n" });
  assert.deepEqual(readCgroupLimits("/app", HOST, read).cpu, { dir: "/app", cores: 8 });
});

test("reads CPU usage from cpu.stat", () => {
  const read = fakeFiles({ "/sys/fs/cgroup/cpu.stat": "usage_usec 1234\nuser_usec 1000\n" });
  assert.equal(readCgroupCpuUsage("/", read), 1234);
  assert.equal(readCgroupCpuUsage("/missing", read), null);
});

test("container memory leaves out the page cache but not tmpfs", () => {
  const read = fakeFiles({
    "/sys/fs/cgroup/memory.current": `${20 * GiB}\n`,
    // file includes 1 GiB of shmem, which is not on the file LRU lists.
    "/sys/fs/cgroup/memory.stat": `anon ${4 * GiB}\nfile ${15 * GiB}\nshmem ${GiB}\nactive_file ${10 * GiB}\ninactive_file ${4 * GiB}\n`,
  });
  assert.equal(readCgroupMemoryUsed("/", 128 * GiB, read), 6 * GiB);
  assert.equal(readCgroupMemoryUsed("/", 4 * GiB, read), 4 * GiB);
  assert.equal(readCgroupMemoryUsed("/missing", 4 * GiB, read), null);
});

test("container uptime is the age of PID 1", () => {
  const fields = Array.from({ length: 50 }, () => "0");
  fields[19] = "12345678";
  const stat = `1 (init) ${fields.join(" ")}`;
  const uptime = readContainerUptime(fakeFiles({ "/proc/uptime": "200000.00 1000000.00\n", "/proc/1/stat": stat }));
  assert.ok(uptime !== null && Math.abs(uptime - 76543.22) < 1e-6);
  assert.equal(readContainerUptime(fakeFiles({ "/proc/uptime": "200000.00 0\n" })), null);
});
