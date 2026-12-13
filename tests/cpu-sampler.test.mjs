import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { cpuVectors } from "./cpu-sampler-vectors.mjs";

const agent = fs.existsSync(new URL("../server.mjs", import.meta.url));
if (agent) {
  process.env.AGENT_PORT = "9101";
  process.env.AGENT_TOKEN = "cpu-contract-fixture";
  process.env.AGENT_HOST_ROOT = "/nonexistent-cpu-contract-root";
  process.env.DOCKER_HOST = "unix:///nonexistent-cpu-contract.sock";
}
const implementation = await import(agent ? "../server.mjs" : "../src/lib/cpu-sampler.mjs");
const { createCpuSampler, cpuPercentBetween, CPU_SAMPLE_MAX_AGE_MS, CPU_SAMPLE_WINDOW_MS } =
  implementation;

for (const [name, before, after, expected] of cpuVectors) {
  test(`CPU counters: ${name}`, () => {
    assert.equal(cpuPercentBetween(before, after), expected);
  });
}

function fixture(samples) {
  let now = 0;
  let reads = 0;
  const waits = [];
  const sample = createCpuSampler(
    () => {
      const value = samples[reads++];
      if (value instanceof Error) throw value;
      assert.ok(value, "unexpected CPU read");
      return value;
    },
    {
      clock: () => now,
      sleep: async (ms) => {
        waits.push(ms);
        now += ms;
      },
    },
  );
  return {
    sample,
    waits,
    reads: () => reads,
    advance: (ms) => {
      now += ms;
    },
  };
}
const a = { idle: 100, total: 200 };
const b = { idle: 140, total: 300 };
const c = { idle: 150, total: 400 };

test("first sample uses a fresh window and a recent sample reuses counters", async () => {
  const f = fixture([a, b, c]);
  assert.equal(await f.sample(), 60);
  assert.equal(await f.sample(), 90);
  assert.deepEqual(f.waits, [CPU_SAMPLE_WINDOW_MS]);
});

for (const age of [CPU_SAMPLE_MAX_AGE_MS, CPU_SAMPLE_MAX_AGE_MS + 1, -1]) {
  test(`sample age ${age} respects freshness and clock rollback`, async () => {
    const f = fixture([a, b, c, { idle: 170, total: 500 }]);
    await f.sample();
    f.advance(age);
    const fresh = age >= 0 && age <= CPU_SAMPLE_MAX_AGE_MS;
    assert.equal(await f.sample(), fresh ? 90 : 80);
    assert.equal(f.waits.length, fresh ? 1 : 2);
  });
}

test("counter reset starts a new window", async () => {
  const f = fixture([a, b, { idle: 10, total: 20 }, { idle: 50, total: 120 }]);
  await f.sample();
  assert.equal(await f.sample(), 60);
  assert.equal(f.waits.length, 2);
});

test("concurrent requests share one measurement", async () => {
  let release;
  let reads = 0;
  const sample = createCpuSampler(() => [a, b][reads++], {
    sleep: () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  });
  const first = sample();
  const second = sample();
  assert.equal(first, second);
  assert.equal(reads, 1);
  release();
  assert.deepEqual(await Promise.all([first, second]), [60, 60]);
  assert.equal(reads, 2);
});

test("read failure clears previous state and permits retry", async () => {
  const f = fixture([a, b, new Error("fixture read failed"), a, b]);
  await f.sample();
  await assert.rejects(f.sample(), /fixture read failed/);
  assert.equal(await f.sample(), 60);
  assert.equal(f.waits.length, 2);
});

test("actual metrics reader uses the shared sampler on cold and warm reads", async () => {
  const metrics = agent ? implementation : await import("../src/lib/system-metrics.ts");
  const original = fs.readFileSync;
  const counters = [
    "cpu 100 0 0 100 0 0 0 0\n",
    "cpu 160 0 0 140 0 0 0 0\n",
    "cpu 250 0 0 150 0 0 0 0\n",
  ];
  let reads = 0;
  fs.readFileSync = function (file, ...args) {
    if (String(file).endsWith("/proc/stat") && args[0] === "utf8") {
      assert.ok(reads < counters.length, "unexpected metrics CPU read");
      return counters[reads++];
    }
    return original.call(this, file, ...args);
  };
  try {
    assert.equal((await metrics.readSystemMetrics()).cpuPercent, 60);
    assert.equal((await metrics.readSystemMetrics()).cpuPercent, 90);
    assert.equal(reads, 3);
  } finally {
    fs.readFileSync = original;
  }
});
