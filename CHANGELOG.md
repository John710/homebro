# Changelog

All notable changes to the HomeHub agent. Format — [Keep a Changelog](https://keepachangelog.com/),
versions — [Semantic Versioning](https://semver.org/).

## [1.0.0] - 2026-12-10

### Added

- `GET /metrics` — host CPU, memory, disks, load average, uptime and CPU count, in the same shape
  HomeHub uses for its own host.
- `GET /health` — liveness and whether the Docker API answers.
- A read-only Docker API facade: every other path is forwarded to the Docker socket; the container
  start/stop/restart actions are allowed only with `AGENT_ALLOW_ACTIONS=1`.
- Optional token protection (`AGENT_TOKEN`), accepted as a bearer header or a query parameter.
- A standalone image (`node:26-alpine`, non-root, no dependencies) and a sample `docker-compose.yml`.
- The image is published to GHCR for `linux/amd64` and `linux/arm64` on a version tag
  (`.github/workflows/docker.yml`), so the same tag installs on a Raspberry Pi and on an amd64 host.
