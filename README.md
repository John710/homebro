<p align="center">
  <img src="docs/logo.svg" alt="HomeBro" width="96">
</p>

<h1 align="center">HomeBro</h1>

<p align="center">A lightweight agent that connects remote Linux hosts to HomeHub.</p>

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

## Documentation

- [Guide](docs/guide.md) — configuration, API and HomeHub integration.
- Configuration examples — [`.env.example`](.env.example), [`docker-compose.yml`](docker-compose.yml).
- [Changelog](CHANGELOG.md) · [Container images](https://github.com/John710/homebro/pkgs/container/homebro).
- [MIT license](LICENSE).
