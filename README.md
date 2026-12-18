<div align="center">
<p align="center">
  <img src="docs/logo.svg" width="180" alt="HomeBro">
</p>

<h1 align="center">HomeBro</h1>

**A tiny agent that lets HomeHub see another host — metrics and Docker over one token-protected API.**

[![Docker Image](https://ghcr-badge.egpl.dev/john710/homebro/size?color=%2344cc11&tag=latest&label=image+size)](https://github.com/John710/homebro/pkgs/container/homebro)
[![GitHub release](https://img.shields.io/github/v/release/John710/homebro?color=%2344cc11)](https://github.com/John710/homebro/releases)
[![GitHub Actions](https://img.shields.io/github/actions/workflow/status/John710/homebro/docker.yml?label=build)](https://github.com/John710/homebro/actions)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[🇷🇺 Русская версия](/README.ru.md)

</div>
---

The agent is a single Node file (`server.mjs`) plus the `package.json` it reads its version from;
its image is `node:26-alpine` with those two files copied in — nothing else is installed.

## Endpoints

| Method | Path                                     | What it does                                                                       |
| ------ | ---------------------------------------- | ---------------------------------------------------------------------------------- |
| GET    | `/health`                                | Public liveness (`{status:"ok"}`); with the token the host name and a Docker ping. |
| GET    | `/metrics`                               | Host metrics (see the shape below).                                                |
| GET    | `/version`, `/containers/…`, `/images/…` | The read-only Docker set HomeHub needs (see below).                                |
| POST   | `/containers/…/(start\|stop\|restart)`   | The container actions, only with `AGENT_ALLOW_ACTIONS=1`.                          |

`/metrics` answers in the same shape HomeHub uses for its own host, so the System
widget can talk to the agent instead of reading `/proc` itself:

```json
{
  "cpuPercent": 4.2,
  "memUsed": 2147483648,
  "memTotal": 8589934592,
  "memPercent": 25,
  "disks": [
    {
      "device": "/dev/sda1",
      "mount": "/",
      "used": 12884901888,
      "total": 32212254720,
      "percent": 40
    }
  ],
  "load1": 0.31,
  "load5": 0.24,
  "load15": 0.19,
  "uptime": 864000,
  "cpus": 4,
  "network": { "rxBps": 125000, "txBps": 48000 },
  "tempC": 47.5
}
```

`network` and `tempC` are `null` when the host does not report them (the first read has no
throughput to diff against, and a host without a thermal zone has no temperature).

Every other path is refused with `403 {error:"FORBIDDEN"}`. The facade is an allowlist of the
Docker reads HomeHub actually makes:

- `GET /version` — the daemon version;
- `GET /containers/json`, `GET /containers/<id>/json` — the container list and one container;
- `GET /containers/<id>/logs`, `GET /containers/<id>/stats` — logs and one stats sample;
- `GET /images/<reference>/json` — the image behind a container;
- `POST /containers/<id>/(start|stop|restart)` — the actions, and only with
  `AGENT_ALLOW_ACTIONS=1`.

A Docker endpoint is root-equivalent: its own `archive` route downloads arbitrary files from the
host (a `:ro` socket mount does not restrict the API), and `info`/`configs` expose the whole
daemon. HomeHub needs none of those, so they are not forwarded: a leaked token is then worth no
more than the dashboard itself.

## Environment

The variable names keep their `AGENT_` prefix from the HomeHub Agent era, so an existing
deployment does not change anything but the image name.

| Variable              | Default                       | Meaning                                                                                                                                                                                                                                |
| --------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AGENT_PORT`          | `9101`                        | Port to listen on.                                                                                                                                                                                                                     |
| `AGENT_TOKEN`         | _(empty)_                     | Shared secret. When set, every request except the public `/health` probe needs `Authorization: Bearer <token>` (or, for reads only, `?token=`; container actions always need the header). Without it the agent is open to the network. |
| `AGENT_HOST_ROOT`     | `/host`                       | Where the host root is mounted read-only, so every disk can be listed. Without `/proc` under it the agent warns at startup and reports the container's own numbers.                                                                    |
| `AGENT_ALLOW_ACTIONS` | _(off)_                       | `1` allows the container start/stop/restart actions.                                                                                                                                                                                   |
| `DOCKER_HOST`         | `unix:///var/run/docker.sock` | Docker endpoint: `unix://<absolute path>`, `http://<host>:<port>` or `https://<host>:<port>`; credentials in the URL are refused.                                                                                                      |
| `APP_VERSION`         | the `package.json` version    | The version `/health` reports; the published image passes its git tag (beta suffix included) here, so a beta image does not look like the release.                                                                                     |

A `DOCKER_HOST` over TCP **is** the Docker API: whoever reaches that port controls the daemon
unless it is configured with TLS client certificates. Keep it on a trusted network; for the
usual setup the socket mount is enough.

`AGENT_HOST_ROOT` must carry the host's `/proc`: without it the agent says so in its log and the
disk, network, temperature and host-name values describe the container, not the host.

### The token

There is no key to be issued: the token is **yours to choose**. Pick a long random string, set it as
`AGENT_TOKEN` on the host, and paste the same value into the HomeHub connection (the “HomeBro”
provider). Both sides only compare the two values, so they must match — nothing else.

```bash
openssl rand -hex 32
```

To change it later, edit `AGENT_TOKEN` in the compose file (or in a `.env` next to it),
`docker compose up -d`, and update the secret of the connection in HomeHub. Leaving it empty makes
the agent open to everyone who can reach the port, so it is meant for a trusted network only.

`/health` is the one public path: without a token it answers `{status:"ok"}` (liveness only), so a
plain probe still shows the agent as up when the secret is wrong — the data calls answer 401.
HomeHub's service check for the HomeBro provider asks `/health`, so a wrong secret shows the agent
as up there while `/metrics` is already 401; the health answer deliberately says nothing about the
token, and the dashboard is expected to check the data call instead. Until HomeHub does, treat a
green service dot as “the process answers”, not as “the secret is right”.

The agent speaks plain HTTP, so the token is not encrypted in transit: keep it on a trusted
network or behind a TLS reverse proxy/VPN. Prefer `Authorization: Bearer` over `?token=`: URLs are
easy to leak into proxy and browser logs (the agent itself redacts the token in its own log).

## Run

The image is published to the GitHub Container Registry for **linux/amd64 and
linux/arm64**: a stable tag `vX.Y.Z` publishes `X.Y.Z`, `X.Y` and `latest`, while a beta
`vX.Y.Z-beta.N` publishes only the prerelease tag and does not move `latest`:

```bash
docker pull ghcr.io/john710/homebro:latest
```

Or build it yourself (the context is this repository):

```bash
docker build -t ghcr.io/john710/homebro:latest .
```

Start it (see `docker-compose.yml` for the same thing in compose form):

```bash
docker run -d --name homebro --restart unless-stopped -p 9101:9101 \
  --read-only --cap-drop ALL --security-opt no-new-privileges \
  -e AGENT_TOKEN="<long random string>" \
  -v /:/host:ro \
  -v /var/run/docker.sock:/var/run/docker.sock:ro \
  --group-add "$(getent group docker | cut -d: -f3)" \
  ghcr.io/john710/homebro:latest
```

`--group-add` is only needed for the Docker part: the socket belongs to `root:docker`
and the agent runs as a non-root user.

The sample `docker-compose.yml` fails closed: it refuses to start while `AGENT_TOKEN` is empty.
Set it in a `.env` file next to the compose file (see `.env.example`). The agent itself still
supports running without a token for a trusted network; remove the `:?` guard in the compose
file for that. The published port comes from `HOMEBRO_PORT` (default `9101`); the agent always
listens on `9101` inside the container, so that one variable is enough.

## Connect it to HomeHub

1. In HomeHub open **Connections** and add a **“HomeBro”** provider.
2. Base URL — the agent address, for example `http://raspberry.local:9101`.
3. Secret — the `AGENT_TOKEN` value (leave it empty when the agent has no token).
4. Pick the machine type (server, Raspberry Pi, NAS, router, computer, laptop, other)
   and, if you like, upload your own icon.
5. In a **System** widget choose that host (instead of “This host”); the
   **Containers** widget accepts the same connection.

## Checks

```bash
npm ci
npm test
```

`npm test` is the Biome check plus the smoke tests in `tests/`, which spawn the server on a
free port and cover health, metrics, the token refusals, path traversal, the Docker allowlist
(a fake daemon checks what is forwarded and that the token is not), the enabled container
actions, a client that disconnects, the missing host root, the startup validation and the token
redaction in the log.

## License

MIT.

## Development conventions

The internal `AGENT_PORT` uses the suite decimal-integer parser (1–65535); missing or blank values keep 9101. Hexadecimal, scientific notation, fractional and invalid values are refused without logging the supplied value. The agent remains a single file with no runtime dependencies.

The suite uses the same `.gitattributes`: text files use LF on every platform, while binary assets remain byte-for-byte unchanged.

CPU sampling follows the same contract in HomeHub and HomeBro: the first read, a reset or a sample older than 60 seconds uses a 150 ms window; recent samples use their counter delta. Concurrent callers share one measurement.

## Keeping suite copies in sync

Run `node scripts/check-suite.mjs` to verify copied suite sources against the shared manifest. Pass `--peer homehub=../homehub`, `--peer familee=../familee`, `--peer finapp=../finapp`, and `--peer homebro=../homebro` as needed, omitting this project or pointing it to the same checkout. Add `--refresh` only after copying deliberate changes to all four checkouts: refresh rejects different sources and needs all four repositories. Commit identical manifests. Only CRLF is normalized; the HomeBro CPU sampler is checked as an embedded region. The checker neither downloads nor executes peer code.

### Container identity, file secrets and verification

Web images run as `node` (UID/GID 1000); HomeBro retains its unprivileged `agent` user and single-file runtime. Application ports, migration paths, Familee media and notification binaries remain application-specific. Web images use the same staged dependency closure, native SQLite pruning, init process and healthcheck pattern. Runtime images contain neither build compilers nor the old curl healthcheck dependency.

Before upgrading an existing root-owned volume, stop writers and back up its database, media and encryption/signing key files. Inspect the intended data directory and prepare ownership for the runtime UID/GID, or explicitly select a compatible container user. Prepare only the application's data/media/cache directories; never recursively change ownership of the mounted host root. Existing unreadable keys or unwritable databases stop startup; the image never repairs ownership or replaces existing secrets automatically. New named volumes inherit the image's prepared data-directory ownership. Custom UIDs also need access to cache/media paths and mounted secret files.

Docker secrets are supported through `DATABASE_URL_FILE`, signing/encryption variable names with `_FILE`, and `OIDC_CLIENT_SECRET_FILE`; FinApp also accepts `COINGECKO_API_KEY_FILE`, HomeBro `AGENT_TOKEN_FILE`. Configure only variables used by that application. File contents lose one trailing line ending; other bytes remain unchanged. A nonempty variable together with its `_FILE` fails startup, as do missing or empty files. Persisted generated-key files keep their previous decoding semantics. Publishing a newly generated key uses an atomic link within the data directory; filesystems without hard-link support should use a pre-created key or a file-backed environment secret. Secret files must be readable by the selected runtime user; contents and file paths are not printed by the loader. The maintenance secret-migration CLI also understands file-backed database URLs and encryption keys.

The shared CI tests code, builds the full runtime image and checks its non-root startup/health, then gates tag publication on real PostgreSQL/MySQL migration and storage contracts and notification Go tests where applicable. Familee keeps its seed/SQL smoke checks. Images publish only for version tags on native amd64/arm64 runners; beta tags are prereleases and do not move stable aliases. Release notes use published ancestor releases rather than timestamps or failed tags. The first release includes the initial commit. Unit discovery includes nested `.test.ts` and `.test.mjs` files across platforms.

Deployment remains an explicit operation. Public examples must use operator-supplied network addresses, resource limits, file-backed secrets and a reverse proxy; no owner's infrastructure belongs in repository files. Existing local Compose files are not changed by this infrastructure refactor.

Linux host metrics use the same reader in HomeHub and HomeBro (embedded in the agent, with no extra runtime file). It prefers mounted host proc files with per-file fallback, caches disk statistics for fifteen seconds, filters/deduplicates mount rows, and treats missing/reset network counters as a fresh baseline. Shared filesystem/clock vectors cover memory, mounts, thermal zones and network rates alongside the CPU contracts.

Whitespace-only agent token files are rejected before startup. Agent smoke fixtures explicitly clear inherited token-file settings.
