# Changelog

All notable changes to HomeBro. Format — [Keep a Changelog](https://keepachangelog.com/),
versions — [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- `/metrics` reports `network` (throughput in bits per second since the previous read) and `tempC`
  (the hottest CPU thermal zone), the fields HomeHub's System widget shows for a host.
- Smoke tests for the token refusals, the query-string token, path traversal, the enabled
  container actions and the token redaction in the log.

### Changed

- `/health` is a public liveness probe (`{status: "ok"}`) like the other suite apps; the
  identity detail (hostname, Docker proof) is still reported to an authorized caller.
- The reported version is read from `package.json` — no second hardcoded copy in `server.mjs`.
- The Docker facade strips the agent's `token` query parameter before forwarding, so the secret
  no longer reaches the Docker daemon; the `..` guard now checks the path only, not the query.
- The sample compose runs read-only, drops capabilities and refuses to start without
  `AGENT_TOKEN`.
- Release notes start at the previous published stable release, so a failed tag no longer hides
  its commits from the next one.
- The image is built on every push and pull request, not only on a tag.

### Fixed

- A Docker response that dies mid-body no longer leaves the dashboard request hanging: the client
  connection is closed instead.
- `AGENT_PORT`, `AGENT_HOST_ROOT` and a `DOCKER_HOST` without a host are validated at startup
  instead of failing with a stack trace.
- `/health` reports the host's own name from the mounted host root instead of the container id.
- JSON answers are sent with `Cache-Control: no-store`.

## [1.1.3] - 2026-12-11

### Fixed

- The image healthcheck uses the Dockerfile shell form (`CMD`), not `CMD-SHELL`, which BuildKit
  rejects; the v1.1.2 tag published nothing, so the fix ships as 1.1.3.

## [1.1.2] - 2026-12-11

### Fixed

- The smoke test reads the expected version from `package.json` instead of a hardcoded string.

## [1.1.1] - 2026-12-11

### Fixed

- The image healthcheck sends the token: with `AGENT_TOKEN` set, the probe used to answer 401
  forever, so every protected deployment showed unhealthy.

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
