/**
 * HomeBro — smoke tests against a spawned server.
 *
 * The server is one file with no dependencies, so the tests spawn it as a child process on a
 * free port (with a token and a Docker socket that does not exist) and cover the paths a
 * dashboard actually uses: health, metrics, the token check, path traversal, the Docker facade's
 * refusals and the container actions when they are enabled.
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
let actionChild = null;
let actionBase = "";
let output = "";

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

/** Spawns an agent on a free port and waits until its health probe answers. */
async function startAgent(extraEnv = {}) {
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const proc = spawn(process.execPath, ["server.mjs"], {
    cwd: root,
    env: {
      ...process.env,
      AGENT_PORT: String(port),
      AGENT_TOKEN: TOKEN,
      AGENT_HOST_ROOT: "/",
      DOCKER_HOST: "unix:///nonexistent-homebro.sock",
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  proc.stdout.on("data", (chunk) => {
    output += chunk;
  });
  proc.stderr.on("data", (chunk) => {
    output += chunk;
  });

  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      const res = await fetch(`${url}/health`, { headers: auth });
      if (res.ok) return { proc, url };
    } catch {
      // Not up yet: the next attempt retries.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  proc.kill("SIGTERM");
  throw new Error("the server did not come up");
}

/** A raw request, so the URL parser in fetch cannot normalize ".." away before it is sent. */
function rawGet(url, target) {
  const { hostname, port } = new URL(url);
  return new Promise((resolve, reject) => {
    const socket = net.connect(Number(port), hostname, () => {
      socket.write(
        `GET ${target} HTTP/1.1\r\nHost: homebro\r\nAuthorization: Bearer ${TOKEN}\r\n` +
          "Connection: close\r\n\r\n",
      );
    });
    let data = "";
    socket.on("data", (chunk) => {
      data += chunk;
    });
    socket.on("end", () => {
      const [head, ...rest] = data.split("\r\n\r\n");
      resolve({ status: Number(head.split(" ")[1]), body: rest.join("\r\n\r\n") });
    });
    socket.on("error", reject);
  });
}

before(async () => {
  const main = await startAgent();
  child = main.proc;
  base = main.url;

  const actions = await startAgent({ AGENT_ALLOW_ACTIONS: "1" });
  actionChild = actions.proc;
  actionBase = actions.url;
});

after(async () => {
  for (const proc of [child, actionChild]) {
    if (!proc) continue;
    proc.kill("SIGTERM");
    await once(proc, "exit").catch(() => {});
  }
});

test("health is a public liveness probe and reports the agent identity with the token", async () => {
  const denied = await fetch(`${base}/health`);
  assert.equal(denied.status, 200);
  const deniedBody = await denied.json();
  assert.deepEqual(deniedBody, { status: "ok" });

  const wrong = await fetch(`${base}/health`, { headers: { Authorization: "Bearer wrong" } });
  assert.equal(wrong.status, 200);
  assert.deepEqual(await wrong.json(), { status: "ok" });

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
  assert.ok(
    body.network === null ||
      (typeof body.network === "object" && typeof body.network.rxBps === "number"),
  );
  assert.ok(body.tempC === null || typeof body.tempC === "number");
});

test("the token protects every path except the liveness probe", async () => {
  const none = await fetch(`${base}/metrics`);
  assert.equal(none.status, 401);
  assert.equal((await none.json()).error, "UNAUTHORIZED");

  const wrong = await fetch(`${base}/metrics`, { headers: { Authorization: "Bearer wrong" } });
  assert.equal(wrong.status, 401);

  const query = await fetch(`${base}/metrics?token=${TOKEN}`);
  assert.equal(query.status, 200);
});

test("the token never reaches the log", async () => {
  const res = await fetch(`${base}/containers/json?token=${TOKEN}`, { headers: auth });
  await res.text();
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(output.includes(TOKEN), false);
});

test("the Docker facade refuses path traversal and keeps the query intact", async () => {
  for (const target of ["/containers/../../version", "/containers/%2e%2e/version"]) {
    const res = await rawGet(base, target);
    assert.equal(res.status, 400, target);
  }

  const doubleSlash = await rawGet(base, "//containers/json");
  assert.equal(doubleSlash.status, 400);

  // A ".." in a Docker filter is data, not a path: it must reach Docker (502 here, no socket).
  const filtered = await fetch(`${base}/containers/json?filters={"name":["a..b"]}`, {
    headers: auth,
  });
  assert.equal(filtered.status, 502);
});

test("container actions stay refused without AGENT_ALLOW_ACTIONS", async () => {
  const res = await fetch(`${base}/containers/abc123/start`, { method: "POST", headers: auth });
  assert.equal(res.status, 405);
  const body = await res.json();
  assert.equal(body.error, "METHOD_NOT_ALLOWED");
});

test("container actions reach Docker when AGENT_ALLOW_ACTIONS is set", async () => {
  const action = await fetch(`${actionBase}/containers/abc123/start`, {
    method: "POST",
    headers: auth,
  });
  assert.equal(action.status, 502);
  assert.equal((await action.json()).error, "DOCKER_UNAVAILABLE");

  const other = await fetch(`${actionBase}/images/create`, { method: "POST", headers: auth });
  assert.equal(other.status, 405);
});

test("the Docker facade answers 502 when the socket is gone", async () => {
  const res = await fetch(`${base}/containers/json`, { headers: auth });
  assert.equal(res.status, 502);
  const body = await res.json();
  assert.equal(body.error, "DOCKER_UNAVAILABLE");
  assert.equal(typeof body.message, "string");
});
