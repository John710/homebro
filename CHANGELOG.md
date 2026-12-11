# Changelog

All notable changes to HomeBro. Format — [Keep a Changelog](https://keepachangelog.com/),
versions — [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Changed

- `/health` is a public liveness probe (`{status: "ok"}`) like the other suite apps; the
  identity detail (hostname, Docker proof) is still reported to an authorized caller.
- The reported version is read from `package.json` — no second hardcoded copy in `server.mjs`.

## [1.1.3] - 2026-12-11

### Fixed

- The image healthcheck now sends the token: with `AGENT_TOKEN` set, the probe used to answer
  401 forever, so every protected deployment showed unhealthy.

## [1.1.0] - 2026-12-11

### Changed

- Renamed from HomeHub Agent to HomeBro: the repository, the package, the GHCR image
  (`ghcr.io/john710/homebro`) and the compose service follow the new name. The environment
  variable names (`AGENT_TOKEN` and friends) and the HTTP API are unchanged, so an existing
  deployment only changes its image name.
- Error responses now carry a `message` next to the `error` code, like the other suite APIs.

### Added

- Smoke tests (`npm test`): health, metrics, the token check and the Docker facade's refusal
  paths against a spawned server.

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
