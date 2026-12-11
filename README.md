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

The agent is a single Node file (`server.mjs`) and its image is `node:26-alpine` with
one file copied in — nothing else is installed.

## Endpoints

| Method | Path            | What it does                                        |
| ------ | --------------- | --------------------------------------------------- |
| GET    | `/health`       | Liveness: `{ ok, name, version, host, docker }`.    |
| GET    | `/metrics`      | Host metrics (see the shape below).                 |
| *      | everything else | Forwarded to the Docker API (read-only, see below). |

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
  "cpus": 4
}
```

Every other path is forwarded to the Docker socket: `GET` always (so the Containers
widget can list, inspect and read stats), and `POST` only for
`/containers/<id>/(start|stop|restart)` and only when `AGENT_ALLOW_ACTIONS=1`.

## Environment

The variable names keep their `AGENT_` prefix from the HomeHub Agent era, so an existing
deployment does not change anything but the image name.

| Variable              | Default                       | Meaning                                                                                                                                   |
| --------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `AGENT_PORT`          | `9101`                        | Port to listen on.                                                                                                                        |
| `AGENT_TOKEN`         | _(empty)_                     | Shared secret. When set, every request needs `Authorization: Bearer <token>` (or `?token=`). Without it the agent is open to the network. |
| `AGENT_HOST_ROOT`     | `/host`                       | Where the host root is mounted read-only, so every disk can be listed.                                                                    |
| `AGENT_ALLOW_ACTIONS` | _(off)_                       | `1` allows the container start/stop/restart actions.                                                                                      |
| `DOCKER_HOST`         | `unix:///var/run/docker.sock` | Docker endpoint: `unix://<path>` or `http://<host>:<port>`.                                                                               |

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

## Run

The image is published to the GitHub Container Registry for **linux/amd64 and
linux/arm64** (a version tag `vX.Y.Z` publishes `X.Y.Z`, `X.Y` and `latest`):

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
  -e AGENT_TOKEN="<long random string>" \
  -v /:/host:ro \
  -v /var/run/docker.sock:/var/run/docker.sock:ro \
  --group-add "$(getent group docker | cut -d: -f3)" \
  ghcr.io/john710/homebro:latest
```

`--group-add` is only needed for the Docker part: the socket belongs to `root:docker`
and the agent runs as a non-root user.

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
npm install
npm test
```

`npm test` is the Biome check plus the smoke tests in `tests/`, which spawn the server on a
free port and cover health, metrics, the token check and the Docker facade's refusal paths.

## License

MIT.
