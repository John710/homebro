# Changelog

All notable changes to HomeBro. Format вЂ” [Keep a Changelog](https://keepachangelog.com/),
versions вЂ” [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.3.1] - 2026-12-29

- Update the lint tool and apply Alpine security updates at build time.
- Run HomeBro with the Node.js binary and its runtime libraries, without npm in the final image.

## [1.3.0] - 2026-12-29

- Advertise the HomeBro protocol version to authenticated health probes and record the source revision in build metadata.

- Sample compose: add `mem_reservation` and a `cpus` limit next to the existing `mem_limit`, matching the suite server compose standard (the image healthcheck is unchanged), and pin the agent to a static address on an explicit subnet.

## [1.2.4] - 2026-12-22

- Update shared GitHub Actions and Biome versions.

## [1.2.3] - 2026-12-21

- Publish the multi-architecture image and release even when database and notification tests do not apply to HomeBro.

## [1.2.2] - 2026-12-21

- Reject whitespace-only agent token files before startup and clear inherited token-file settings in smoke fixtures.

- Add an offline shared-source manifest gate and cross-repository drift/refresh contracts, including the CPU sampler embedded in HomeBro.

- Share container file-secret loading, runtime and test/release tooling; run web images without root, stage actual native driver closures, and gate tag-only publication on runtime, SQL and notification contracts. Existing volume ownership requires explicit preparation.

- Share the complete Linux host metrics reader with the suite while keeping HomeBro standalone: host proc fallback, fifteen-second disk cache, portable mount filtering, memory/thermal handling and network counter reset recovery.

- Share CPU sampling with the suite: use a fresh 150 ms window on first, stale or reset reads, coalesce concurrent measurements, and cover both actual metrics readers with identical contract fixtures.

- Validate AGENT_PORT with the shared strict decimal-integer contract and redact invalid values; keep the standalone zero-dependency runtime.

- Align the suite text/binary Git attributes so Windows checkouts keep LF without changing binary assets.

## [1.2.1] - 2026-12-12

### Fixed

- Container actions (POST) accept the token in the `Authorization` header only; a
  `?token=` in the query string still authorizes reads but no longer drives a write,
  so a token leaked into proxy logs cannot start or stop containers.
- CPU and memory metrics are read from the mounted host root's `/proc` when it is
  present (like disks, network and temperature already were), falling back to the
  container's own `/proc`.
- Non-streaming Docker reads time out after 30 seconds instead of waiting on a wedged
  daemon forever; JSON answers carry `x-content-type-options: nosniff`.
- Container identifiers are validated with the suite's Docker ID shape before anything
  is forwarded, as in HomeHub.

## [1.2.0] - 2026-12-12

### Added

- `/health` reports the version of the build: CI passes the git tag number (beta suffix included)
  as `APP_VERSION`, so a `v1.2.0-beta.1` image says `1.2.0-beta.1` instead of the release version
  in `package.json`; a local build falls back to `package.json`.

## [1.1.4] - 2026-12-12

### Added

- `/metrics` reports `network` (throughput in bits per second since the previous read) and `tempC`
  (the hottest CPU thermal zone), the fields HomeHub's System widget shows for a host.
- Smoke tests for the token refusals, the query-string token, path traversal, the enabled
  container actions, a client that disconnects, the missing host root and the startup validation;
  a fake Docker server checks what the facade forwards and that the token is not forwarded.

### Changed

- The Docker facade is an allowlist: only the reads HomeHub makes (`/version`,
  `/containers/json`, `/containers/<id>/(json|logs|stats)`, `/images/<reference>/json`) are
  forwarded, everything else answers `403 FORBIDDEN`. Docker's `archive`, `info` and `configs`
  routes read the whole host, so a leaked token can no longer reach them.
- `/health` is a public liveness probe (`{status: "ok"}`) like the other suite apps; the
  identity detail (hostname, Docker proof) is still reported to an authorized caller. The README
  says plainly that the answer cannot validate the token.
- The reported version is read from `package.json` вЂ” no second hardcoded copy in `server.mjs`.
- The Docker facade strips the agent's `token` query parameter before forwarding, so the secret
  no longer reaches the Docker daemon; the `..` guard now checks the path only, not the query.
- The sample compose runs read-only, drops capabilities and refuses to start without
  `AGENT_TOKEN`; the published port comes from `HOMEBRO_PORT`, and `AGENT_PORT` is fixed inside
  the container, so the mapping cannot drift.
- A missing host root (`/proc` under `AGENT_HOST_ROOT`) is reported at startup instead of
  silently reporting the container's own numbers.
- Disk usage is cached for 15 seconds, so a hung NFS/CIFS mount cannot stall `/health` and
  `/metrics` on every request.
- `DOCKER_HOST` accepts `https://<host>:<port>` as well as `http://`, and a unix socket path must
  be absolute; credentials in the URL are refused instead of silently dropped.
- A beta tag passes the version guard and publishes a pre-release without moving `latest`.
- Release notes start at the previous published stable release, so a failed tag no longer hides
  its commits from the next one; the previous release is chosen by version, not creation date.
- The image is built on every push and pull request, not only on a tag.
- `engines.node` is `>=26`, matching the image and CI; the package names its `license` and
  `repository`.

### Fixed

- A Docker response that dies mid-body no longer leaves the dashboard request hanging: the client
  connection is closed instead.
- A JSON answer is not written to a response whose client has already gone.
- `AGENT_PORT`, `AGENT_HOST_ROOT` and a `DOCKER_HOST` without a host are validated at startup
  instead of failing with a stack trace.
- `/health` reports the host's own name from the mounted host root instead of the container id.
- JSON answers are sent with `Cache-Control: no-store`.
- `scripts/release-notes.mjs` no longer drops the root commit when there is no previous release.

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

- Smoke tests (`npm test`): the health token, the metrics shape, the actions refused without the
  flag and the missing-socket answer of the facade, against a spawned server.

## [1.0.0] - 2026-12-10

### Added

- `GET /metrics` вЂ” host CPU, memory, disks, load average, uptime and CPU count, in the same shape
  HomeHub uses for its own host.
- `GET /health` вЂ” liveness and whether the Docker API answers.
- A read-only Docker API facade: every other path is forwarded to the Docker socket; the container
  start/stop/restart actions are allowed only with `AGENT_ALLOW_ACTIONS=1`.
- Optional token protection (`AGENT_TOKEN`), accepted as a bearer header or a query parameter.
- A standalone image (`node:26-alpine`, non-root, no dependencies) and a sample `docker-compose.yml`.
- The image is published to GHCR for `linux/amd64` and `linux/arm64` on a version tag
  (`.github/workflows/docker.yml`), so the same tag installs on a Raspberry Pi and on an amd64 host.
