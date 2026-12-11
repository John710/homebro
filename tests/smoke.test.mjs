/**
 * HomeBro — smoke tests against a spawned server.
 *
 * The server is one file with no dependencies, so the tests spawn it as a child process on a
 * free port (with a token and a Docker socket that does not exist) and cover the paths a
 * dashboard actually uses: health, metrics, the token check and the Docker facade's refusals.
 * Run with `npm test` (Node's built-in runner, no test dependencies).
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import net from "node:net";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import pkg from "../package.json" with { type: "json" };

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const TOKEN = "smoke-token-0123456789abcdef";
const auth = { Authorization: `Bearer ${TOKEN}` };

let child = null;
let base = "";

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

before(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ["server.mjs"], {
    cwd: root,
    env: {
      ...process.env,
      AGENT_PORT: String(port),
      AGENT_TOKEN: TOKEN,
      AGENT_HOST_ROOT: "/",
      DOCKER_HOST: "unix:///nonexistent-homebro.sock",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      const res = await fetch(`${base}/health`, { headers: auth });
      if (res.ok) return;
    } catch {
      // Not up yet: the next attempt retries.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("the server did not come up");
});

after(async () => {
  if (!child) return;
  child.kill("SIGTERM");
  await once(child, "exit").catch(() => {});
});

test("health needs the token and reports the agent identity", async () => {
  const denied = await fetch(`${base}/health`);
  assert.equal(denied.status, 401);
  const deniedBody = await denied.json();
  assert.equal(deniedBody.error, "UNAUTHORIZED");
  assert.equal(typeof deniedBody.message, "string");

  const res = await fetch(`${base}/health`, { headers: auth });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.name, "homebro");
  assert.equal(body.version, pkg.version);
  assert.equal(typeof body.docker, "boolean");
});

test("metrics answers in the HomeHub shape", async () => {
  const res = await fetch(`${base}/metrics`, { headers: auth });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(typeof body.cpuPercent, "number");
  assert.equal(typeof body.memTotal, "number");
  assert.equal(typeof body.uptime, "number");
});

test("container actions stay refused without AGENT_ALLOW_ACTIONS", async () => {
  const res = await fetch(`${base}/containers/abc123/start`, { method: "POST", headers: auth });
  assert.equal(res.status, 405);
  const body = await res.json();
  assert.equal(body.error, "METHOD_NOT_ALLOWED");
});

test("the Docker facade answers 502 when the socket is gone", async () => {
  const res = await fetch(`${base}/containers/json`, { headers: auth });
  assert.equal(res.status, 502);
  const body = await res.json();
  assert.equal(body.error, "DOCKER_UNAVAILABLE");
  assert.equal(typeof body.message, "string");
});
