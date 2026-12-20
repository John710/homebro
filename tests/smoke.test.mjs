/**
 * HomeBro — smoke tests against a spawned server.
 *
 * The server is one file with no dependencies, so the tests spawn it as a child process on a
 * free port (with a token and a Docker socket that does not exist) and cover the paths a
 * dashboard actually uses: health, the build version, metrics, the token check, path traversal,
 * the Docker facade's allowlist and refusals, the container actions when they are enabled, a
 * client that goes away, and the startup validation. One agent talks to a fake Docker server, so
 * the forwarding itself (and the removal of the token from it) is checked without a real daemon.
 * Run with `npm test` (Node's built-in runner, no test dependencies).
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import pkg from "../package.json" with { type: "json" };

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const TOKEN = "smoke-token-0123456789abcdef";
const auth = { Authorization: `Bearer ${TOKEN}` };

/** Every variable the agent reads; a value left in the parent's environment is not trusted. */
const AGENT_VARS = [
  "AGENT_PORT",
  "AGENT_TOKEN",
  "AGENT_TOKEN_FILE",
  "AGENT_HOST_ROOT",
  "AGENT_ALLOW_ACTIONS",
  "APP_VERSION",
  "DOCKER_HOST",
];

let child = null;
let base = "";
let actionChild = null;
let actionBase = "";
let proxyChild = null;
let proxyBase = "";
let noRootChild = null;
let dockerServer = null;
/** What the fake Docker server received, so forwarding can be checked. */
const dockerSeen = [];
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

function agentEnv(extra = {}) {
  const env = { ...process.env };
  for (const name of AGENT_VARS) delete env[name];
  return {
    ...env,
    AGENT_TOKEN: TOKEN,
    AGENT_HOST_ROOT: "/",
    DOCKER_HOST: "unix:///nonexistent-homebro.sock",
    ...extra,
  };
}

/** Spawns an agent on a free port and waits until its health probe answers. */
async function startAgent(extraEnv = {}) {
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const proc = spawn(process.execPath, ["server.mjs"], {
    cwd: root,
    env: agentEnv({ AGENT_PORT: String(port), ...extraEnv }),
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

/** Stops an agent, also when it has already exited (a listener on "exit" would never fire). */
async function stop(proc) {
  if (!proc || proc.exitCode !== null) return;
  proc.kill("SIGTERM");
  await Promise.race([once(proc, "exit"), new Promise((resolve) => setTimeout(resolve, 3000))]);
  if (proc.exitCode === null) proc.kill("SIGKILL");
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
    socket.setTimeout(3000, () => {
      socket.destroy(new Error(`no answer for ${target}`));
    });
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

/** Sends a request and drops the socket before the answer arrives. */
function abortRequest(url, target, waitMs = 40) {
  const { hostname, port } = new URL(url);
  return new Promise((resolve, reject) => {
    const socket = net.connect(Number(port), hostname, () => {
      socket.write(
        `GET ${target} HTTP/1.1\r\nHost: homebro\r\nAuthorization: Bearer ${TOKEN}\r\n` +
          "Connection: close\r\n\r\n",
      );
      setTimeout(() => {
        socket.destroy();
        resolve();
      }, waitMs);
    });
    socket.on("error", reject);
  });
}

/** Runs the agent to its own exit (a configuration error) and returns the code and the log. */
function runOnce(extra) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ["server.mjs"], {
      cwd: root,
      env: agentEnv(extra),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let log = "";
    proc.stdout.on("data", (chunk) => {
      log += chunk;
    });
    proc.stderr.on("data", (chunk) => {
      log += chunk;
    });
    const timer = setTimeout(() => {
      proc.kill("SIGKILL");
      reject(new Error(`the server did not exit: ${log}`));
    }, 5000);
    proc.once("exit", (code) => {
      clearTimeout(timer);
      resolve({ code, log });
    });
  });
}

before(async () => {
  const fakePort = await freePort();
  dockerServer = http.createServer((req, res) => {
    dockerSeen.push({ url: req.url, authorization: req.headers.authorization });
    if (req.url.startsWith("/containers/abc/stats")) {
      // A slow Docker, so a client can go away while the answer is still coming.
      setTimeout(() => {
        if (res.destroyed) return;
        res.writeHead(200, { "content-type": "application/json" });
        res.end("{}");
      }, 400);
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ forwarded: req.url }));
  });
  await new Promise((resolve) => dockerServer.listen(fakePort, "127.0.0.1", resolve));

  const main = await startAgent();
  child = main.proc;
  base = main.url;

  const actions = await startAgent({ AGENT_ALLOW_ACTIONS: "1" });
  actionChild = actions.proc;
  actionBase = actions.url;

  const proxy = await startAgent({ DOCKER_HOST: `http://127.0.0.1:${fakePort}` });
  proxyChild = proxy.proc;
  proxyBase = proxy.url;

  const noRoot = await startAgent({ AGENT_HOST_ROOT: "/nonexistent-homebro-root" });
  noRootChild = noRoot.proc;
});

after(async () => {
  for (const proc of [child, actionChild, proxyChild, noRootChild]) {
    await stop(proc);
  }
  if (dockerServer) {
    dockerServer.closeAllConnections();
    await new Promise((resolve) => dockerServer.close(resolve));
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

test("APP_VERSION from the build wins over package.json", async () => {
  const built = await startAgent({ APP_VERSION: "9.9.9-beta.1" });
  try {
    const res = await fetch(`${built.url}/health`, { headers: auth });
    assert.equal((await res.json()).version, "9.9.9-beta.1");
  } finally {
    await stop(built.proc);
  }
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
  // The line is still logged, with the value replaced: the test proves the redaction, not a
  // missing log entry.
  assert.match(output, /GET \/containers\/json\?token=\*\*\* 502/);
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

test("the Docker facade forwards only the reads HomeHub needs", async () => {
  for (const target of [
    "/info",
    "/events",
    "/system/df",
    "/images/json",
    "/containers/abc/archive?path=/etc/hostname",
    "/containers/abc/delete",
    "/configs",
  ]) {
    const res = await fetch(`${base}${target}`, { headers: auth });
    assert.equal(res.status, 403, target);
    assert.equal((await res.json()).error, "FORBIDDEN");
  }

  // The allowlisted paths are not refused by the facade itself (502: there is no socket here).
  for (const target of [
    "/version",
    "/containers/json",
    "/containers/abc/json",
    "/containers/abc/logs?tail=10",
    "/containers/abc/stats?stream=false",
    "/images/ghcr.io/john710/homebro:latest/json",
  ]) {
    const res = await fetch(`${base}${target}`, { headers: auth });
    assert.equal(res.status, 502, target);
  }
});

test("a forwarded request loses the agent token and the authorization header", async () => {
  dockerSeen.length = 0;
  const res = await fetch(`${proxyBase}/containers/json?all=1&token=${TOKEN}`, { headers: auth });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { forwarded: "/containers/json?all=1" });
  assert.deepEqual(
    dockerSeen.map((seen) => seen.url),
    ["/containers/json?all=1"],
  );
  assert.equal(dockerSeen[0].authorization, undefined);

  dockerSeen.length = 0;
  const image = await fetch(`${proxyBase}/images/ghcr.io/john710/homebro:latest/json`, {
    headers: auth,
  });
  assert.equal(image.status, 200);
  assert.deepEqual(await image.json(), {
    forwarded: "/images/ghcr.io/john710/homebro:latest/json",
  });
});

test("a refused Docker path never reaches the daemon", async () => {
  dockerSeen.length = 0;
  for (const target of [
    "/info",
    "/containers/abc/archive?path=/host/etc/hostname",
    "/containers/bad%20id/json",
  ]) {
    const res = await fetch(`${proxyBase}${target}`, { headers: auth });
    assert.equal(res.status, 403, target);
  }
  assert.deepEqual(dockerSeen, []);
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

test("a token in the query string does not authorize a container action", async () => {
  const res = await fetch(`${actionBase}/containers/abc123/start?token=${TOKEN}`, {
    method: "POST",
  });
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error, "UNAUTHORIZED");

  // Reads keep accepting the query token.
  const read = await fetch(`${actionBase}/metrics?token=${TOKEN}`);
  assert.equal(read.status, 200);
  assert.equal(read.headers.get("x-content-type-options"), "nosniff");
});

test("the Docker facade answers 502 when the socket is gone", async () => {
  const res = await fetch(`${base}/containers/json`, { headers: auth });
  assert.equal(res.status, 502);
  const body = await res.json();
  assert.equal(body.error, "DOCKER_UNAVAILABLE");
  assert.equal(typeof body.message, "string");
});

test("a client that goes away does not take the agent down", async () => {
  await abortRequest(base, "/metrics");
  await new Promise((resolve) => setTimeout(resolve, 400));
  await abortRequest(proxyBase, "/containers/abc/stats?stream=false");
  await new Promise((resolve) => setTimeout(resolve, 600));

  assert.equal(child.exitCode, null);
  assert.equal(proxyChild.exitCode, null);
  const res = await fetch(`${base}/health`, { headers: auth });
  assert.equal(res.status, 200);
});

test("a missing host root is reported at startup and metrics still answer", async () => {
  assert.match(output, /WARNING: no host root at \/nonexistent-homebro-root/);
  const res = await fetch(`${base}/metrics`, { headers: auth });
  assert.equal(res.status, 200);
});

test("startup refuses a bad port, a relative socket path and credentials in DOCKER_HOST", async () => {
  const port = await runOnce({ AGENT_PORT: "not-a-port" });
  assert.equal(port.code, 1);
  assert.match(port.log, /AGENT_PORT must be an integer/);

  const relative = await runOnce({ DOCKER_HOST: "unix://relative.sock" });
  assert.equal(relative.code, 1);
  assert.match(relative.log, /socket path must be absolute/);

  const credentials = await runOnce({ DOCKER_HOST: "http://user:pass@127.0.0.1:2375" });
  assert.equal(credentials.code, 1);
  assert.match(credentials.log, /must not carry credentials/);
});

test("startup refuses whitespace-only token files before reaching Docker or listening", async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "suite-agent-token-"));
  const file = path.join(directory, "token");
  try {
    for (const value of ["   \n", "\t \r\n"]) {
      writeFileSync(file, value);
      const result = await runOnce({
        AGENT_TOKEN: "",
        AGENT_TOKEN_FILE: file,
        DOCKER_HOST: "unsupported-test://",
      });
      assert.equal(result.code, 1);
      assert.match(result.log, /AGENT_TOKEN_FILE is empty/);
      assert.doesNotMatch(result.log, /listening on|Unsupported DOCKER_HOST/);
      assert.equal(readFileSync(file, "utf8"), value);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
