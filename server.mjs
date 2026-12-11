/**
 * HomeBro (the HomeHub agent) — a tiny standalone HTTP service for a remote host.
 *
 * It gives the HomeHub dashboard two things over HTTP:
 *   - GET /health  — liveness plus whether the Docker socket answers;
 *   - GET /metrics — host metrics in the same shape as src/lib/system-metrics.ts, so the System
 *     widget can talk to the agent instead of reading /proc and /host itself.
 * Every other path is forwarded to the Docker socket as a read-only facade: GET always, and the
 * container start/stop/restart actions only when AGENT_ALLOW_ACTIONS=1 (see the "Containers"
 * widget). The agent uses Node builtins only, so it needs no npm install and runs from a very
 * small image (see Dockerfile).
 */

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const NAME = "homebro";
const VERSION = JSON.parse(
  fs.readFileSync(new URL("./package.json", import.meta.url), "utf8"),
).version;

/* --- configuration ------------------------------------------------------------------------- */

const PORT = Number.parseInt(process.env.AGENT_PORT ?? "9101", 10);
/** Empty means the agent is not protected: anyone on the network may call it. */
const TOKEN = process.env.AGENT_TOKEN ?? "";
/** Where the host root is mounted read-only, so every disk of the host can be listed. */
const HOST_ROOT = process.env.AGENT_HOST_ROOT ?? "/host";
/** Container actions stay disabled unless the owner explicitly turns them on. */
const ALLOW_ACTIONS = process.env.AGENT_ALLOW_ACTIONS === "1";
const DOCKER_HOST = process.env.DOCKER_HOST ?? "unix:///var/run/docker.sock";

/**
 * The address the Docker daemon is reached at. Only a unix socket and a plain HTTP endpoint are
 * supported, which covers the two usual deployments of the agent (a local socket, or a TCP port
 * published by the daemon).
 */
function parseDockerHost(value) {
  if (value.startsWith("unix://")) {
    const socketPath = value.slice("unix://".length);
    if (!socketPath) throw new Error(`DOCKER_HOST has no socket path: ${value}`);
    return { socketPath };
  }
  if (value.startsWith("http://")) {
    const url = new URL(value);
    return { host: url.hostname, port: url.port ? Number.parseInt(url.port, 10) : 80 };
  }
  throw new Error(
    `Unsupported DOCKER_HOST, expected unix://<path> or http://<host>:<port>: ${value}`,
  );
}

let docker;
try {
  docker = parseDockerHost(DOCKER_HOST);
} catch (error) {
  console.error(`[${NAME}] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

/* --- host metrics (mirrors src/lib/system-metrics.ts) -------------------------------------- */

/** Filesystem types that are real storage; everything else (proc, tmpfs, overlay, ...) is skipped. */
const REAL_FILESYSTEMS = new Set([
  "ext2",
  "ext3",
  "ext4",
  "xfs",
  "btrfs",
  "zfs",
  "f2fs",
  "vfat",
  "msdos",
  "exfat",
  "ntfs",
  "ntfs3",
  "fuseblk",
  "reiserfs",
  "jfs",
  "udf",
  "iso9660",
  "hfs",
  "hfsplus",
  "nfs",
  "nfs4",
  "cifs",
  "smb3",
]);

/** Mount points that are system noise on a home dashboard. */
const SKIP_MOUNTS = ["/boot", "/sys", "/proc", "/dev", "/run", "/snap"];

/** A CPU sample older than this is not a usable base for a delta. */
const CPU_SAMPLE_MAX_AGE_MS = 60_000;
/** Window used when no usable previous CPU sample exists. */
const CPU_SAMPLE_WINDOW_MS = 150;

/**
 * The previous CPU counters with the time they were taken. The agent is called at arbitrary
 * intervals, so keeping the timestamp lets a stale sample be detected instead of producing a
 * meaningless percentage.
 */
let prevCpu = null;

function readCpu() {
  const line = fs.readFileSync("/proc/stat", "utf8").split("\n")[0] ?? "";
  const parts = line.trim().split(/\s+/).slice(1).map(Number);
  const [user = 0, nice = 0, system = 0, idle = 0, iowait = 0, irq = 0, softirq = 0, steal = 0] =
    parts;
  return {
    idle: idle + iowait,
    total: user + nice + system + idle + iowait + irq + softirq + steal,
  };
}

function readMem() {
  const text = fs.readFileSync("/proc/meminfo", "utf8");
  const kb = (key) => {
    const match = text.match(new RegExp(`^${key}:\\s+(\\d+) kB`, "m"));
    return match ? Number(match[1]) * 1024 : 0;
  };
  const total = kb("MemTotal");
  const available = kb("MemAvailable");
  return { total, used: Math.max(0, total - available) };
}

function percent(used, total) {
  return total > 0 ? round1((used / total) * 100) : 0;
}

function round1(value) {
  return Math.round(value * 10) / 10;
}

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** The busy share between two samples of the CPU counters, clamped to 0..100. */
function cpuPercentBetween(before, after) {
  const total = after.total - before.total;
  if (total <= 0) return 0;
  const idle = after.idle - before.idle;
  return Math.max(0, Math.min(100, (1 - idle / total) * 100));
}

/**
 * CPU usage in percent. A recent previous sample gives an exact delta; otherwise (first call, or a
 * pause longer than a minute) two samples 150 ms apart are taken, so the number is never a cold
 * zero.
 */
async function readCpuPercent() {
  const now = readCpu();
  if (prevCpu && now.total > prevCpu.total && Date.now() - prevCpu.at <= CPU_SAMPLE_MAX_AGE_MS) {
    const value = cpuPercentBetween(prevCpu, now);
    prevCpu = { ...now, at: Date.now() };
    return value;
  }

  await sleep(CPU_SAMPLE_WINDOW_MS);
  const second = readCpu();
  const value = second.total > now.total ? cpuPercentBetween(now, second) : 0;
  prevCpu = { ...second, at: Date.now() };
  return value;
}

/** The mount table to read and the prefix the statfs paths need. */
function hostMounts() {
  const hostFile = path.join(HOST_ROOT, "proc/1/mounts");
  try {
    fs.accessSync(hostFile, fs.constants.R_OK);
    return { file: hostFile, prefix: HOST_ROOT };
  } catch {
    return { file: "/proc/mounts", prefix: "" };
  }
}

/** The octal escapes the mount table uses for spaces and other awkward characters. */
function unescapeMount(value) {
  return value.replace(/\\(\d{3})/g, (_match, octal) => {
    return String.fromCharCode(Number.parseInt(octal, 8));
  });
}

/** Every real filesystem of the host, the root disk first. */
function readDisks() {
  const { file, prefix } = hostMounts();
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return [];
  }

  // One device may be mounted (or bind-mounted) several times: keep "/" when it is there, else the
  // shortest mount point, so a work directory never hides a disk.
  const mounts = new Map();
  for (const line of text.split("\n")) {
    const parts = line.split(" ");
    if (parts.length < 3) continue;
    const [device, rawMount, type] = parts;
    if (!REAL_FILESYSTEMS.has(type)) continue;

    const mount = unescapeMount(rawMount);
    if (SKIP_MOUNTS.some((skip) => mount === skip || mount.startsWith(`${skip}/`))) continue;

    const current = mounts.get(device);
    if (!current) {
      mounts.set(device, mount);
    } else if (mount === "/" || (current !== "/" && mount.length < current.length)) {
      mounts.set(device, mount);
    }
  }

  const disks = [];
  for (const [device, mount] of mounts) {
    try {
      const stat = fs.statfsSync(path.join(prefix, mount));
      const total = stat.blocks * stat.bsize;
      const used = (stat.blocks - stat.bfree) * stat.bsize;
      disks.push({ device, mount, used, total, percent: percent(used, total) });
    } catch {
      // A mount that vanished between the read and the statfs is simply not shown.
    }
  }

  return disks.sort((a, b) => {
    if (a.mount === "/") return -1;
    if (b.mount === "/") return 1;
    return a.mount.localeCompare(b.mount);
  });
}

async function readSystemMetrics() {
  let cpuPercent = 0;
  try {
    cpuPercent = await readCpuPercent();
  } catch {
    cpuPercent = 0;
  }

  let mem = { total: 0, used: 0 };
  try {
    mem = readMem();
  } catch {
    mem = { total: 0, used: 0 };
  }

  const load = os.loadavg();
  return {
    cpuPercent: round1(cpuPercent),
    memUsed: mem.used,
    memTotal: mem.total,
    memPercent: percent(mem.used, mem.total),
    disks: readDisks(),
    load1: load[0] ?? 0,
    load5: load[1] ?? 0,
    load15: load[2] ?? 0,
    uptime: os.uptime(),
    cpus: os.cpus().length,
  };
}

/* --- HTTP ---------------------------------------------------------------------------------- */

/** Timing-safe comparison: both sides are hashed first, so the lengths never matter. */
function sameSecret(provided, expected) {
  const a = crypto.createHash("sha256").update(provided).digest();
  const b = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

/** The token may arrive as `Authorization: Bearer <token>` or as `?token=<token>`. */
function authorized(req, url) {
  if (!TOKEN) return true;
  const header = req.headers.authorization ?? "";
  const bearer = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
  const query = url.searchParams.get("token") ?? "";
  return sameSecret(bearer, TOKEN) || sameSecret(query, TOKEN);
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

function logRequest(method, target, status) {
  console.log(`[${NAME}] ${method} ${redactToken(target)} ${status}`);
}

/** The token may travel in the query string; it must never end up in the log. */
function redactToken(target) {
  return target.replace(/([?&]token=)[^&]*/gi, "$1***");
}

/** Whether the Docker API answers its ping; used by /health. */
function dockerAvailable() {
  return new Promise((resolve) => {
    const probe = http.request({ ...docker, method: "GET", path: "/_ping" }, (res) => {
      res.resume();
      const status = res.statusCode ?? 0;
      resolve(status >= 200 && status < 300);
    });
    probe.setTimeout(1500, () => {
      resolve(false);
      probe.destroy();
    });
    probe.on("error", () => {
      resolve(false);
    });
    probe.end();
  });
}

/** Container actions are the only writes the facade allows, and only when enabled. */
const CONTAINER_ACTION = /^\/containers\/[^/]+\/(start|stop|restart)$/;

/**
 * The path to forward to the Docker API, or null when it is not safe to use. The value is handed
 * to the socket verbatim, so it must be absolute and must not climb out of the API root.
 */
function dockerPath(target) {
  if (!target.startsWith("/") || target.startsWith("//")) return null;
  // Checked on the raw string: the URL parser would silently resolve ".." (also as "%2e") away.
  if (/\.\.|%2e/i.test(target)) return null;
  const parsed = new URL(target, "http://homebro.local");
  return `${parsed.pathname}${parsed.search}`;
}

/** Forwards the request to the Docker socket and streams the answer back unchanged. */
function proxyDocker(req, res, target) {
  const upstream = http.request(
    {
      ...docker,
      method: req.method,
      path: target,
      headers: { "content-type": "application/json" },
    },
    (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode ?? 502, {
        "content-type": upstreamRes.headers["content-type"] ?? "application/json",
      });
      upstreamRes.pipe(res);
    },
  );

  upstream.on("error", () => {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    sendJson(res, 502, { error: "DOCKER_UNAVAILABLE", message: "Docker API is unavailable" });
  });

  req.pipe(upstream);
}

async function handle(req, res) {
  const method = req.method ?? "GET";
  const target = req.url ?? "/";

  let url;
  try {
    url = new URL(target, "http://homebro.local");
  } catch {
    sendJson(res, 400, { error: "BAD_REQUEST", message: "Bad request" });
    return;
  }

  // Liveness is public, like the other suite apps' /health: an unauthenticated
  // probe gets only {status:"ok"}. The identity detail (hostname, Docker proof)
  // is reported to an authorized caller, which is what the dashboard sends.
  if (method === "GET" && url.pathname === "/health") {
    if (authorized(req, url)) {
      sendJson(res, 200, {
        ok: true,
        name: NAME,
        version: VERSION,
        host: os.hostname(),
        docker: await dockerAvailable(),
      });
    } else {
      sendJson(res, 200, { status: "ok" });
    }
    return;
  }

  if (!authorized(req, url)) {
    sendJson(res, 401, { error: "UNAUTHORIZED", message: "Unauthorized" });
    return;
  }

  if (method === "GET" && url.pathname === "/metrics") {
    sendJson(res, 200, await readSystemMetrics());
    return;
  }

  const isAction = method === "POST" && ALLOW_ACTIONS && CONTAINER_ACTION.test(url.pathname);
  if (method !== "GET" && !isAction) {
    sendJson(res, 405, { error: "METHOD_NOT_ALLOWED", message: "Method not allowed" });
    return;
  }

  const forwarded = dockerPath(target);
  if (!forwarded) {
    sendJson(res, 400, { error: "BAD_REQUEST", message: "Bad request" });
    return;
  }

  proxyDocker(req, res, forwarded);
}

const server = http.createServer((req, res) => {
  res.on("finish", () => {
    logRequest(req.method ?? "?", req.url ?? "/", res.statusCode);
  });
  handle(req, res).catch((error) => {
    console.error(`[${NAME}] request failed`, error);
    if (res.headersSent) {
      res.destroy();
      return;
    }
    sendJson(res, 500, { error: "INTERNAL_ERROR", message: "Internal error" });
  });
});

server.on("error", (error) => {
  console.error(`[${NAME}] server error`, error);
  process.exit(1);
});

function shutdown(signal) {
  console.log(`[${NAME}] ${signal} received, stopping`);
  server.close(() => {
    process.exit(0);
  });
  // Do not wait forever for keep-alive connections to end.
  setTimeout(() => {
    process.exit(0);
  }, 2000).unref();
}

process.on("SIGTERM", () => {
  shutdown("SIGTERM");
});
process.on("SIGINT", () => {
  shutdown("SIGINT");
});

server.listen(PORT, () => {
  console.log(`[${NAME}] v${VERSION} listening on 0.0.0.0:${PORT}`);
  console.log(
    `[${NAME}] docker: ${DOCKER_HOST} (actions ${ALLOW_ACTIONS ? "enabled" : "disabled"})`,
  );
  console.log(`[${NAME}] host root: ${HOST_ROOT}`);
  if (!TOKEN) {
    console.log(
      `[${NAME}] WARNING: AGENT_TOKEN is not set, the agent is unauthenticated. ` +
        `Generate one with: openssl rand -hex 32`,
    );
  }
});
