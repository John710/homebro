/** Identical filesystem/clock vectors exercise the real HomeHub core and HomeBro inline reader. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const agent =
  JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).name === "homebro";
if (agent) {
  process.env.AGENT_PORT = "9101";
  process.env.AGENT_HOST_ROOT = "/suite-unmounted";
  process.env.DOCKER_HOST = "unix:///tmp/suite-unused.sock";
  delete process.env.AGENT_TOKEN_FILE;
}
const { createLinuxMetricsReader } = await import(
  agent ? "../server.mjs" : "../src/lib/linux-metrics.mjs"
);

function fixture() {
  let now = 0;
  let cpu = 0;
  const files = new Map([
    ["/fixture/proc/meminfo", "MemTotal: 1000 kB\nMemAvailable: 400 kB\n"],
    ["/fixture/proc/1/mounts", "/dev/root / ext4 rw 0 0\n"],
    ["/fixture/proc/net/dev", "lo: 999 0 0 0 0 0 0 0 999\neth0: 100 0 0 0 0 0 0 0 200\n"],
    ["/fixture/etc/hostname", "real-host\n"],
  ]);
  const directories = new Map();
  const stats = new Map([["/fixture/", { blocks: 100, bfree: 30, bsize: 1024 }]]);
  const statCalls = [];
  const io = {
    constants: { R_OK: 4 },
    readFileSync(file) {
      if (file === "/fixture/proc/stat" || file === "/proc/stat") {
        cpu += 100;
        return `cpu ${cpu} 0 0 ${cpu} 0 0 0 0\n`;
      }
      if (!files.has(file)) throw new Error("fixture file absent");
      return files.get(file);
    },
    accessSync(file) {
      if (!files.has(file)) throw new Error("fixture file absent");
    },
    readdirSync(file) {
      if (!directories.has(file)) throw new Error("fixture directory absent");
      return directories.get(file);
    },
    statfsSync(file) {
      statCalls.push(file);
      if (!stats.has(file)) throw new Error("fixture mount vanished");
      return stats.get(file);
    },
  };
  const system = {
    hostname: () => "container-host",
    cpus: () => [{}, {}, {}, {}],
    uptime: () => 3600,
    loadavg: () => [1, 2, 3],
  };
  const reader = createLinuxMetricsReader({
    hostRoot: "/fixture",
    io,
    system,
    clock: () => now,
    sleep: async (ms) => {
      now += ms;
    },
  });
  return {
    ...reader,
    files,
    directories,
    stats,
    statCalls,
    advance: (ms) => {
      now += ms;
    },
  };
}

describe("shared Linux metrics", () => {
  it("keeps the public shape, host memory, first network baseline and host identity", async () => {
    const f = fixture();
    const result = await f.readSystemMetrics();
    assert.deepEqual(
      Object.keys(result).sort(),
      [
        "cpuPercent",
        "memUsed",
        "memTotal",
        "memPercent",
        "disks",
        "load1",
        "load5",
        "load15",
        "uptime",
        "cpus",
        "network",
        "tempC",
      ].sort(),
    );
    assert.equal(result.cpuPercent, 50);
    assert.equal(result.memTotal, 1024000);
    assert.equal(result.memUsed, 614400);
    assert.equal(result.memPercent, 60);
    assert.equal(result.cpus, 4);
    assert.equal(result.uptime, 3600);
    assert.deepEqual([result.load1, result.load5, result.load15], [1, 2, 3]);
    assert.equal(result.network, null);
    assert.equal(result.tempC, null);
    assert.equal(f.readHostName(), "real-host");
  });

  it("falls back per proc file and hostname when mounted host data is unavailable", async () => {
    const f = fixture();
    f.files.delete("/fixture/proc/meminfo");
    f.files.set("/proc/meminfo", "MemTotal: 2000 kB\nMemAvailable: 500 kB\n");
    f.files.delete("/fixture/proc/1/mounts");
    f.files.set("/proc/mounts", "/dev/root / ext4 rw 0 0\n");
    f.stats.set("/", { blocks: 20, bfree: 5, bsize: 100 });
    f.files.delete("/fixture/etc/hostname");
    const metrics = await f.readSystemMetrics();
    assert.equal(metrics.memTotal, 2048000);
    assert.equal(metrics.memPercent, 75);
    assert.equal(metrics.disks[0].total, 2000);
    assert.equal(f.readHostName(), "container-host");
  });

  it("deduplicates devices, decodes mounts, filters noise and skips vanished filesystems", async () => {
    const f = fixture();
    f.files.set(
      "/fixture/proc/1/mounts",
      [
        "/dev/root /long/bind ext4 rw 0 0",
        "/dev/root / ext4 rw 0 0",
        "tank/data /media/a\\040b zfs rw 0 0",
        "/dev/boot /boot ext4 rw 0 0",
        "overlay /overlay overlay rw 0 0",
        "/dev/missing /gone ext4 rw 0 0",
        "/dev/traversal /../outside ext4 rw 0 0",
        "/dev/relative relative ext4 rw 0 0",
      ].join("\n"),
    );
    f.stats.set("/fixture/media/a b", { blocks: 40, bfree: 10, bsize: 100 });
    const metrics = await f.readSystemMetrics();
    assert.deepEqual(
      metrics.disks.map((disk) => disk.mount),
      ["/", "/media/a b"],
    );
    assert.equal(metrics.disks[1].percent, 75);
    assert.equal(f.statCalls.includes("/outside"), false);
  });

  it("caches disk statistics for fifteen seconds and refreshes after a clock rollback", async () => {
    const f = fixture();
    await f.readSystemMetrics();
    f.advance(1000);
    await f.readSystemMetrics();
    assert.equal(f.statCalls.length, 1);
    f.advance(15000);
    await f.readSystemMetrics();
    assert.equal(f.statCalls.length, 2);
    f.advance(-20000);
    await f.readSystemMetrics();
    assert.equal(f.statCalls.length, 3);
  });

  it("reports bits per second without loopback or malformed counters", async () => {
    const f = fixture();
    await f.readSystemMetrics();
    f.files.set(
      "/fixture/proc/net/dev",
      "lo: 99999 0 0 0 0 0 0 0 99999\neth0: 200 0 0 0 0 0 0 0 400\nbroken: NaN 0 0 0 0 0 0 0 -8\n",
    );
    f.advance(1000);
    assert.deepEqual((await f.readSystemMetrics()).network, { rxBps: 800, txBps: 1600 });
  });

  it("starts a new network baseline after counter resets, lost proc data or clock rollback", async () => {
    const f = fixture();
    await f.readSystemMetrics();
    f.advance(1000);
    f.files.set("/fixture/proc/net/dev", "eth0: 1 0 0 0 0 0 0 0 2\n");
    assert.equal((await f.readSystemMetrics()).network, null);
    f.files.delete("/fixture/proc/net/dev");
    assert.equal((await f.readSystemMetrics()).network, null);
    f.files.set("/fixture/proc/net/dev", "eth0: 100 0 0 0 0 0 0 0 200\n");
    f.advance(1000);
    assert.equal((await f.readSystemMetrics()).network, null);
    f.advance(-5000);
    assert.equal((await f.readSystemMetrics()).network, null);
  });

  it("uses the hottest readable thermal zone and does not cache missing sensors", async () => {
    const f = fixture();
    f.directories.set("/fixture/sys/class/thermal", [
      "thermal_zone0",
      "thermal_zone1",
      "thermal_zone2",
      "cooling_device0",
    ]);
    f.files.set("/fixture/sys/class/thermal/thermal_zone0/temp", "43000\n");
    f.files.set("/fixture/sys/class/thermal/thermal_zone1/temp", "55123\n");
    f.files.set("/fixture/sys/class/thermal/thermal_zone2/temp", "NaN\n");
    assert.equal((await f.readSystemMetrics()).tempC, 55.1);
    f.directories.delete("/fixture/sys/class/thermal");
    assert.equal((await f.readSystemMetrics()).tempC, null);
    f.directories.set("/sys/class/thermal", ["thermal_zone0"]);
    f.files.set("/sys/class/thermal/thermal_zone0/temp", "32000\n");
    assert.equal((await f.readSystemMetrics()).tempC, 32);
  });

  it("clamps memory to its total and degrades safely on an unreadable meminfo", async () => {
    const f = fixture();
    f.files.set("/fixture/proc/meminfo", "MemTotal: 1000 kB\nMemAvailable: 2000 kB\n");
    assert.equal((await f.readSystemMetrics()).memUsed, 0);
    f.files.delete("/fixture/proc/meminfo");
    const result = await f.readSystemMetrics();
    assert.equal(result.memTotal, 0);
    assert.equal(result.memUsed, 0);
    assert.equal(result.memPercent, 0);
  });
});
