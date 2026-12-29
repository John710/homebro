<p align="center">
  <img src="docs/logo.svg" alt="HomeBro" width="96">
</p>

<h1 align="center">HomeBro</h1>

<p align="center">Лёгкий агент, который подключает удалённые Linux-хосты к <a href="https://github.com/John710/homehub">HomeHub</a>.</p>

<p align="center">
  <a href="https://github.com/John710/homebro/pkgs/container/homebro"><img alt="Docker Image" src="https://ghcr-badge.egpl.dev/john710/homebro/size?color=%2344cc11&amp;tag=latest&amp;label=размер+образа"></a>
  <a href="https://github.com/John710/homebro/releases"><img alt="GitHub release" src="https://img.shields.io/github/v/release/John710/homebro?color=%2344cc11"></a>
  <a href="https://github.com/John710/homebro/actions"><img alt="GitHub Actions" src="https://img.shields.io/github/actions/workflow/status/John710/homebro/docker.yml?label=сборка"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
</p>

<p align="center">
  <a href="#быстрый-старт">Быстрый старт</a>
  · <a href="docs/guide.ru.md">Руководство</a>
  · <a href="https://github.com/John710/homebro/releases">Релизы</a>
  · <a href="https://github.com/John710/homebro/issues">Ошибки и предложения</a>
  · <a href="README.md">English</a>
</p>

## Возможности

- Передаёт загрузку процессора и использование памяти и дисков.
- Показывает контейнеры и образы при настроенном доступе к Docker.
- Позволяет отдельно включить запуск, остановку и перезапуск контейнеров.

## Быстрый старт

Понадобятся Docker и Docker Compose.

```bash
git clone https://github.com/John710/homebro.git
cd homebro
cp .env.example .env
```

На отслеживаемом хосте задайте случайный `AGENT_TOKEN` в `.env`. Для мониторинга Docker укажите в `DOCKER_GID` ID группы Docker на хосте. Если нужны только метрики, уберите монтирование сокета Docker и `group_add` из Compose.

```bash
docker compose up -d
```

Добавьте подключение **HomeBro** в [HomeHub](https://github.com/John710/homehub) с адресом агента (порт `9101` по умолчанию) и тем же токеном. Выберите его в виджете **Система** или **Контейнеры**.

Ответ проверки состояния с токеном содержит версию протокола агента и доступность Docker.

## Документация

- [Руководство](docs/guide.ru.md) — настройка, API и подключение к HomeHub.
- Примеры настроек — [`.env.example`](.env.example), [`docker-compose.yml`](docker-compose.yml).
- [Список изменений](CHANGELOG.md) · [Образы](https://github.com/John710/homebro/pkgs/container/homebro).
- [Лицензия MIT](LICENSE).
