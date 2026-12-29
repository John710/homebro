/**
 * HomeBro (the HomeHub agent) — a tiny standalone HTTP service for a remote host.
 *
 * It gives the HomeHub dashboard two things over HTTP:
 *   - GET /health  — a public liveness probe, plus the agent identity and whether the Docker
 *     socket answers for an authorized caller;
 *   - GET /metrics — host metrics in the same shape as src/lib/system-metrics.ts, so the System
 *     widget can talk to the agent instead of reading /proc and /host itself.
 * A fixed set of read-only Docker GETs (list, inspect, logs, stats, image inspect, version) is
 * forwarded to the Docker socket; the container start/stop/restart actions are the only writes,
 * and only when AGENT_ALLOW_ACTIONS=1 (see the "Containers" widget). Everything else is refused:
 * Docker's own `archive`, `info` and `configs` routes read the whole host, so a leaked token must
 * not reach them. The agent uses Node builtins only, so it needs no npm install and runs from a
 * very small image (see Dockerfile).
 */

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";

const NAME = "homebro";
/**
 * The version this build carries. Normally package.json's; CI passes the git tag
 * number (beta suffix included) as a build argument into APP_VERSION, so a beta
 * image reports "0.2.0-beta.1" instead of pretending to be the release.
 */
const VERSION =
  process.env.APP_VERSION ||
  JSON.parse(fs.readFileSync(new URL("./package.json", import.meta.url), "utf8")).version;

/* --- configuration ------------------------------------------------------------------------- */

/**
 * @param {string | undefined} value
 * @param {number} fallback
 * @param {string} name
 * @param {number} [maximum]
 */
function parsePositiveInteger(value, fallback, name, maximum = Number.MAX_SAFE_INTEGER) {
  const text = value?.trim();
  if (!text) return fallback;
  const parsed = Number(text);
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(parsed) || parsed < 1 || parsed > maximum) {
    throw new Error(`[env] ${name} must be an integer between 1 and ${maximum}`);
  }
  return parsed;
}
let PORT = 9101;
try {
  PORT = parsePositiveInteger(process.env.AGENT_PORT, 9101, "AGENT_PORT", 65535);
} catch (error) {
  console.error(`[${NAME}] ${error instanceof Error ? error.message : "Invalid AGENT_PORT"}`);
  process.exit(1);
}
/** Empty means the agent is not protected: anyone on the network may call it. */
// suite:file-secrets:start
export function loadSecretFiles(names, target = process.env) {
  for (const name of names) {
    const file = target[`${name}_FILE`];
    if (!file?.trim()) continue;
    if (target[name]?.trim()) throw new Error(`[env] Configure either ${name} or ${name}_FILE`);
    let value;
    try {
      const stat = fs.statSync(file);
      if (!stat.isFile() || stat.size > 1048576) throw new Error("Invalid secret file");
      value = fs.readFileSync(file, "utf8").replace(/\r?\n$/, "");
    } catch {
      throw new Error(`[env] Cannot read ${name}_FILE`);
    }
    if (value.trim().length === 0) throw new Error(`[env] ${name}_FILE is empty`);
    target[name] = value;
  }
}
// suite:file-secrets:end
loadSecretFiles(["AGENT_TOKEN"]);

const TOKEN = process.env.AGENT_TOKEN ?? "";
/** Where the host root is mounted read-only, so every disk of the host can be listed. */
const HOST_ROOT = process.env.AGENT_HOST_ROOT ?? "/host";
if (!path.isAbsolute(HOST_ROOT)) {
  console.error(`[${NAME}] AGENT_HOST_ROOT must be an absolute path: ${HOST_ROOT}`);
  process.exit(1);
}
/** Without /proc under the mounted root the metrics describe the container, not the host. */
const HOST_ROOT_READY = fs.existsSync(path.join(HOST_ROOT, "proc"));
/** Container actions stay disabled unless the owner explicitly turns them on. */
const ALLOW_ACTIONS = process.env.AGENT_ALLOW_ACTIONS === "1";
const DOCKER_HOST = process.env.DOCKER_HOST ?? "unix:///var/run/docker.sock";

/**
 * The address the Docker daemon is reached at, with the transport its scheme needs. A unix socket
 * and plain or TLS HTTP are supported, which covers the two usual deployments of the agent (a
 * local socket, or a TCP port published by the daemon). Credentials in the URL are refused instead
 * of being silently dropped: Docker authenticates with TLS client certificates, not a password.
 */
function parseDockerHost(value) {
  if (value.startsWith("unix://")) {
    const socketPath = value.slice("unix://".length);
    if (!socketPath) throw new Error(`DOCKER_HOST has no socket path: ${value}`);
    if (!path.isAbsolute(socketPath)) {
      throw new Error(`DOCKER_HOST socket path must be absolute: ${value}`);
    }
    return { transport: http.request, options: { socketPath } };
  }
  if (value.startsWith("http://") || value.startsWith("https://")) {
    const url = new URL(value);
    if (!url.hostname) throw new Error(`DOCKER_HOST has no host: ${value}`);
    if (url.username || url.password) {
      throw new Error(`DOCKER_HOST must not carry credentials: ${value}`);
    }
    const secure = url.protocol === "https:";
    return {
      transport: secure ? https.request : http.request,
      options: {
        host: url.hostname,
        port: url.port ? Number.parseInt(url.port, 10) : secure ? 443 : 80,
      },
    };
  }
  throw new Error(
    `Unsupported DOCKER_HOST, expected unix://<path>, http://<host>:<port> or ` +
      `https://<host>:<port>: ${value}`,
  );
}

let docker;
try {
  docker = parseDockerHost(DOCKER_HOST);
} catch (error) {
  console.error(`[${NAME}] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

/** One request to the Docker endpoint over the transport its scheme needs. */
function dockerRequest(options, callback) {
  return docker.transport({ ...docker.options, ...options }, callback);
}

/* --- host metrics (mirrors src/lib/system-metrics.ts) -------------------------------------- */

/** Shared suite CPU sampling; copied inline into HomeBro to preserve its single runtime file. */
export const CPU_SAMPLE_MAX_AGE_MS = 60_000;
export const CPU_SAMPLE_WINDOW_MS = 150;

/** @typedef {{idle: number, total: number}} CpuCounters */
/** @param {CpuCounters} sample */
function usableCpuCounters(sample) {
  return (
    Number.isFinite(sample.idle) &&
    Number.isFinite(sample.total) &&
    sample.idle >= 0 &&
    sample.total >= sample.idle
  );
}

/** @param {CpuCounters} before @param {CpuCounters} after */
export function cpuPercentBetween(before, after) {
  if (!usableCpuCounters(before) || !usableCpuCounters(after)) return 0;
  const total = after.total - before.total;
  const idle = after.idle - before.idle;
  if (total <= 0 || idle < 0) return 0;
  return Math.max(0, Math.min(100, (1 - idle / total) * 100));
}

/**
 * One in-flight measurement serves simultaneous callers. First, stale or reset
 * samples use a short fresh window; recent increasing counters use their delta.
 * @param {() => CpuCounters} read
 * @param {{clock?: () => number, sleep?: (ms: number) => Promise<void>}} options
 * @returns {() => Promise<number>}
 */
export function createCpuSampler(read, options = {}) {
  const clock = options.clock ?? Date.now;
  const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  /** @type {(CpuCounters & {at: number}) | null} */
  let previous = null;
  /** @type {Promise<number> | null} */
  let pending = null;

  const measure = async () => {
    try {
      const first = read();
      const at = clock();
      const age = previous ? at - previous.at : Number.POSITIVE_INFINITY;
      if (
        previous &&
        age >= 0 &&
        age <= CPU_SAMPLE_MAX_AGE_MS &&
        usableCpuCounters(first) &&
        first.total > previous.total &&
        first.idle >= previous.idle
      ) {
        const value = cpuPercentBetween(previous, first);
        previous = { ...first, at };
        return value;
      }
      await sleep(CPU_SAMPLE_WINDOW_MS);
      const second = read();
      previous = usableCpuCounters(second) ? { ...second, at: clock() } : null;
      return cpuPercentBetween(first, second);
    } catch (error) {
      previous = null;
      throw error;
    }
  };

  return () => {
    pending ??= measure().finally(() => {
      pending = null;
    });
    return pending;
  };
}

/** Shared Linux metrics reader; embedded unchanged into HomeBro's single runtime file. */
export function createLinuxMetricsReader({
  hostRoot = "/host",
  io = fs,
  system = os,
  clock = Date.now,
  sleep,
} = {}) {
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

  /** Reads a host /proc file: the mounted host root first, the container's own /proc as fallback. */
  function readProcFile(name) {
    try {
      return io.readFileSync(path.join(hostRoot, "proc", name), "utf8");
    } catch {
      // Missing or unreadable host proc: use the container's proc for this read.
    }
    return io.readFileSync(path.join("/proc", name), "utf8");
  }

  function readCpu() {
    const line = readProcFile("stat").split("\n")[0] ?? "";
    const parts = line.trim().split(/\s+/).slice(1).map(Number);
    const [user = 0, nice = 0, system = 0, idle = 0, iowait = 0, irq = 0, softirq = 0, steal = 0] =
      parts;
    return {
      idle: idle + iowait,
      total: user + nice + system + idle + iowait + irq + softirq + steal,
    };
  }

  function readMem() {
    const text = readProcFile("meminfo");
    const kb = (key) => {
      const match = text.match(new RegExp(`^${key}:\\s+(\\d+) kB`, "m"));
      return match ? Number(match[1]) * 1024 : 0;
    };
    const total = kb("MemTotal");
    const available = kb("MemAvailable");
    if (!Number.isFinite(total) || !Number.isFinite(available)) return { total: 0, used: 0 };
    return { total, used: Math.max(0, Math.min(total, total - available)) };
  }

  function percent(used, total) {
    return total > 0 ? round1((used / total) * 100) : 0;
  }

  function round1(value) {
    return Math.round(value * 10) / 10;
  }

  const readCpuPercent = createCpuSampler(readCpu, { clock, sleep });

  /** The mount table to read and the prefix the statfs paths need. */
  function hostMounts() {
    const hostFile = path.join(hostRoot, "proc/1/mounts");
    try {
      io.accessSync(hostFile, io.constants.R_OK);
      return { file: hostFile, prefix: hostRoot };
    } catch {
      return { file: "/proc/mounts", prefix: "" };
    }
  }

  /** The host's own name from the mounted root, or the container hostname when it is unavailable. */
  function hostName() {
    try {
      const name = io.readFileSync(path.join(hostRoot, "etc/hostname"), "utf8").trim();
      if (name) return name;
    } catch {
      // The host root is not mounted (or not readable): fall back to the container's hostname.
    }
    return system.hostname();
  }

  /** The octal escapes the mount table uses for spaces and other awkward characters. */
  function unescapeMount(value) {
    return value.replace(/\\([0-7]{3})/g, (_match, octal) => {
      return String.fromCharCode(Number.parseInt(octal, 8));
    });
  }

  /** Disks are re-read at most this often, so a dead network mount cannot stall every request. */
  const DISKS_TTL_MS = 15_000;
  /** The last disk list and when it was read; `statfs` on a hung NFS share blocks the whole loop. */
  let disksCache = { at: null, disks: [] };

  /** Every real filesystem of the host, the root disk first. */
  function readDisks() {
    const now = clock();
    const age = disksCache.at === null ? Number.POSITIVE_INFINITY : now - disksCache.at;
    if (age >= 0 && age < DISKS_TTL_MS) return disksCache.disks;

    const disks = [];
    const { file, prefix } = hostMounts();
    let text = "";
    try {
      text = io.readFileSync(file, "utf8");
    } catch {
      // The mount table is unreadable (the host root is gone): no disks until the next try.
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
      if (!mount.startsWith("/") || mount.split("/").includes("..")) continue;
      if (SKIP_MOUNTS.some((skip) => mount === skip || mount.startsWith(`${skip}/`))) continue;

      const current = mounts.get(device);
      if (!current) {
        mounts.set(device, mount);
      } else if (mount === "/" || (current !== "/" && mount.length < current.length)) {
        mounts.set(device, mount);
      }
    }

    for (const [device, mount] of mounts) {
      try {
        const stat = io.statfsSync(path.join(prefix, mount));
        const total = stat.blocks * stat.bsize;
        const used = (stat.blocks - stat.bfree) * stat.bsize;
        disks.push({ device, mount, used, total, percent: percent(used, total) });
      } catch {
        // A mount that vanished between the read and the statfs is simply not shown.
      }
    }

    disks.sort((a, b) => {
      if (a.mount === "/") return -1;
      if (b.mount === "/") return 1;
      return a.mount.localeCompare(b.mount);
    });
    disksCache = { at: now, disks };
    return disks;
  }

  /** The previous network counters with the time they were taken, like the CPU sample. */
  let prevNet = null;

  /** Sums the byte counters of /proc/net/dev over every interface but loopback. */
  function readNetCounters() {
    for (const file of [path.join(hostRoot, "proc/net/dev"), "/proc/net/dev"]) {
      try {
        const text = io.readFileSync(file, "utf8");
        let rx = 0;
        let tx = 0;
        for (const line of text.split("\n")) {
          const [namePart, rest] = line.split(":");
          const name = namePart?.trim();
          if (!name || name === "lo" || !rest) continue;
          const fields = rest.trim().split(/\s+/).map(Number);
          const received = fields[0];
          const sent = fields[8];
          if (
            !Number.isSafeInteger(received) ||
            !Number.isSafeInteger(sent) ||
            received < 0 ||
            sent < 0
          )
            continue;
          rx += received;
          tx += sent;
        }
        return { rx, tx };
      } catch {
        // Try the next path (the container's own /proc when the host root is not mounted).
      }
    }
    return null;
  }

  /** Throughput over every non-loopback interface since the previous read, in bits per second. */
  function readNetwork() {
    const counters = readNetCounters();
    if (!counters) {
      prevNet = null;
      return null;
    }
    const now = clock();
    const previous = prevNet;
    prevNet = { ...counters, at: now };
    if (!previous || now <= previous.at || counters.rx < previous.rx || counters.tx < previous.tx)
      return null;
    const seconds = (now - previous.at) / 1000;
    return {
      rxBps: Math.round(Math.max(0, ((counters.rx - previous.rx) * 8) / seconds)),
      txBps: Math.round(Math.max(0, ((counters.tx - previous.tx) * 8) / seconds)),
    };
  }

  /** The hottest CPU thermal zone under /sys (millidegrees), or null where there is none. */
  function readTemp() {
    for (const root of [path.join(hostRoot, "sys/class/thermal"), "/sys/class/thermal"]) {
      let zones;
      try {
        zones = io.readdirSync(root);
      } catch {
        continue;
      }
      let hottest = null;
      for (const zone of zones) {
        if (!zone.startsWith("thermal_zone")) continue;
        try {
          const milli = Number(io.readFileSync(path.join(root, zone, "temp"), "utf8").trim());
          if (!Number.isFinite(milli) || milli <= 0) continue;
          // The maximum over zones prefers the hottest sensor (the CPU package, where present).
          const celsius = milli / 1000;
          if (hottest === null || celsius > hottest) hottest = celsius;
        } catch {
          // A zone that vanished mid-read is simply skipped.
        }
      }
      if (hottest !== null) return round1(hottest);
    }
    return null;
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

    const load = system.loadavg();
    return {
      cpuPercent: round1(cpuPercent),
      memUsed: mem.used,
      memTotal: mem.total,
      memPercent: percent(mem.used, mem.total),
      disks: readDisks(),
      load1: load[0] ?? 0,
      load5: load[1] ?? 0,
      load15: load[2] ?? 0,
      uptime: system.uptime(),
      cpus: system.cpus().length,
      network: readNetwork(),
      tempC: readTemp(),
    };
  }

  return { readSystemMetrics, readHostName: hostName };
}

// suite:linux-metrics:end

const hostMetrics = createLinuxMetricsReader({ hostRoot: HOST_ROOT });
export const readSystemMetrics = hostMetrics.readSystemMetrics;
const hostName = hostMetrics.readHostName;

/* --- HTTP ---------------------------------------------------------------------------------- */

/** Timing-safe comparison: both sides are hashed first, so the lengths never matter. */
function sameSecret(provided, expected) {
  const a = crypto.createHash("sha256").update(provided).digest();
  const b = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

/**
 * The token may arrive as `Authorization: Bearer <token>` or, for reads, as
 * `?token=<token>`. Writes (the container actions) accept the header only: a
 * token in a query string lands in proxy logs and browser history, and a leaked
 * query token must not be able to drive a POST.
 */
function authorized(req, url) {
  if (!TOKEN) return true;
  const header = req.headers.authorization ?? "";
  const bearer = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
  if (sameSecret(bearer, TOKEN)) return true;
  if ((req.method ?? "GET") !== "GET") return false;
  const query = url.searchParams.get("token") ?? "";
  return sameSecret(query, TOKEN);
}

function sendJson(res, status, payload) {
  // A client that went away (or a second write after the answer) has nothing to receive.
  if (res.destroyed || res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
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
    const probe = dockerRequest({ method: "GET", path: "/_ping" }, (res) => {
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

/**
 * The identifier shape every Docker call site accepts (the HomeHub docker-id validation).
 * Container actions are the only writes the facade allows, and only when enabled.
 */
const CONTAINER_ACTION = /^\/containers\/[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,190}\/(start|stop|restart)$/;

/**
 * The Docker reads that HomeHub needs: the container list, one container, its logs and stats, an
 * image by reference, and the daemon version. A Docker endpoint is root-equivalent (its `archive`
 * route reads the host filesystem, `info` and `configs` the whole daemon), so everything outside
 * this list is refused rather than forwarded.
 */
const DOCKER_GET = [
  /^\/version$/,
  /^\/containers\/json$/,
  /^\/containers\/[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,190}\/(json|logs|stats)$/,
  /^\/images\/.+\/json$/,
];

/**
 * The path to forward to the Docker API, or null when it is not safe to use. The value is handed
 * to the socket verbatim, so it must be absolute and must not climb out of the API root. The
 * agent's own token is removed: it is ours, not a Docker query parameter.
 */
function dockerPath(target) {
  if (!target.startsWith("/") || target.startsWith("//")) return null;
  const queryAt = target.indexOf("?");
  const rawPath = queryAt === -1 ? target : target.slice(0, queryAt);
  // Checked on the raw path: the URL parser would silently resolve ".." (also as "%2e") away.
  if (/\.\.|%2e/i.test(rawPath)) return null;
  const parsed = new URL(target, "http://homebro.local");
  parsed.searchParams.delete("token");
  return `${parsed.pathname}${parsed.search}`;
}

/** Forwards the request to the Docker socket and streams the answer back unchanged. */
function proxyDocker(req, res, target) {
  // Streaming answers (followed logs, streamed stats) run until the client ends
  // them; every other read is a bounded JSON answer and gets a bounded wait, so a
  // wedged daemon cannot hold the dashboard request (and its socket) forever.
  const streaming = /[?&](follow|stream)=1\b/.test(target);
  const upstream = dockerRequest(
    {
      method: req.method,
      path: target,
      headers: { "content-type": "application/json" },
    },
    (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode ?? 502, {
        "content-type": upstreamRes.headers["content-type"] ?? "application/json",
        "x-content-type-options": "nosniff",
      });
      upstreamRes.pipe(res);

      // An upstream that dies mid-body must not leave the dashboard request hanging: the client
      // gets a closed connection (the headers are already sent, so a 502 is not possible).
      upstreamRes.on("error", () => {
        res.destroy();
      });
      upstreamRes.on("close", () => {
        if (!upstreamRes.complete) res.destroy();
      });
    },
  );

  if (!streaming) {
    upstream.setTimeout(30_000, () => {
      if (!res.headersSent) {
        sendJson(res, 504, { error: "DOCKER_TIMEOUT", message: "Docker API timed out" });
      } else {
        res.destroy();
      }
      upstream.destroy();
    });
  }

  upstream.on("error", () => {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    sendJson(res, 502, { error: "DOCKER_UNAVAILABLE", message: "Docker API is unavailable" });
  });

  // A client that goes away must not leave the Docker request running.
  res.on("close", () => {
    if (!res.writableFinished) upstream.destroy();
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
  // A 200 here says nothing about the token: a health check must not be used to
  // validate the secret (ask /metrics for that, it answers 401 when it is wrong).
  if (method === "GET" && url.pathname === "/health") {
    if (authorized(req, url)) {
      sendJson(res, 200, {
        ok: true,
        agentProtocol: 1,
        name: NAME,
        version: VERSION,
        host: hostName(),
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

  const forwardedPath = new URL(forwarded, "http://homebro.local").pathname;
  if (!isAction && !DOCKER_GET.some((pattern) => pattern.test(forwardedPath))) {
    sendJson(res, 403, { error: "FORBIDDEN", message: "Docker path is not allowed" });
    return;
  }

  proxyDocker(req, res, forwarded);
}

const server = http.createServer((req, res) => {
  // A dashboard that vanished mid-response must not crash the agent.
  res.on("error", () => {});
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

if (import.meta.main) {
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
    if (!HOST_ROOT_READY) {
      console.log(
        `[${NAME}] WARNING: no host root at ${HOST_ROOT} (its /proc is missing): disks, network, ` +
          `temperature and the host name fall back to the container. Mount the host root ` +
          `read-only, see docker-compose.yml.`,
      );
    }
    if (!TOKEN) {
      console.log(
        `[${NAME}] WARNING: AGENT_TOKEN is not set, the agent is unauthenticated. ` +
          `Generate one with: openssl rand -hex 32`,
      );
    }
  });
}
