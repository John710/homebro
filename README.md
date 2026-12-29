<p align="center">
  <img src="docs/logo.svg" alt="HomeBro" width="96">
</p>

<h1 align="center">HomeBro</h1>

<p align="center">A lightweight agent that connects remote Linux hosts to <a href="https://github.com/John710/homehub">HomeHub</a>.</p>

<p align="center">
  <a href="https://github.com/John710/homebro/pkgs/container/homebro"><img alt="Docker Image" src="https://ghcr-badge.egpl.dev/john710/homebro/size?color=%2344cc11&amp;tag=latest&amp;label=image+size"></a>
  <a href="https://github.com/John710/homebro/releases"><img alt="GitHub release" src="https://img.shields.io/github/v/release/John710/homebro?color=%2344cc11"></a>
  <a href="https://github.com/John710/homebro/actions"><img alt="GitHub Actions" src="https://img.shields.io/github/actions/workflow/status/John710/homebro/docker.yml?label=build"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
</p>

<p align="center">
  <a href="#quick-start">Quick start</a>
  · <a href="docs/guide.md">Guide</a>
  · <a href="https://github.com/John710/homebro/releases">Releases</a>
  · <a href="https://github.com/John710/homebro/issues">Issues</a>
  · <a href="README.ru.md">Русский</a>
</p>

## Features

- Report host CPU, memory and disk usage.
- Show Docker containers and images when Docker access is configured.
- Enable container start, stop and restart explicitly when needed.

## Quick start

You need Docker and Docker Compose.

```bash
git clone https://github.com/John710/homebro.git
cd homebro
cp .env.example .env
```

On the host you want to monitor, set a random `AGENT_TOKEN` in `.env`. For Docker monitoring, also set `DOCKER_GID` to the host's Docker group ID. For metrics only, remove the Docker socket mount and `group_add` from the Compose file.

```bash
docker compose up -d
```

Add a **HomeBro** connection in [HomeHub](https://github.com/John710/homehub) with the agent URL (port `9101` by default) and the same token. Select it in a **System** or **Containers** widget.

An authenticated health response includes the agent protocol version and reports Docker availability.

## Documentation

- [Guide](docs/guide.md) — configuration, API and HomeHub integration.
- Configuration examples — [`.env.example`](.env.example), [`docker-compose.yml`](docker-compose.yml).
- [Changelog](CHANGELOG.md) · [Container images](https://github.com/John710/homebro/pkgs/container/homebro).
- [MIT license](LICENSE).
