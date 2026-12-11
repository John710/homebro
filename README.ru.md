<div align="center">
<p align="center">
  <img src="docs/logo.svg" width="180" alt="HomeBro">
</p>

<h1 align="center">HomeBro</h1>

**Крошечный агент, который показывает HomeHub другой хост: метрики и Docker по одному API с токеном.**

[![Docker Image](https://ghcr-badge.egpl.dev/john710/homebro/size?color=%2344cc11&tag=latest&label=размер+образа)](https://github.com/John710/homebro/pkgs/container/homebro)
[![GitHub release](https://img.shields.io/github/v/release/John710/homebro?color=%2344cc11)](https://github.com/John710/homebro/releases)
[![GitHub Actions](https://img.shields.io/github/actions/workflow/status/John710/homebro/docker.yml?label=сборка)](https://github.com/John710/homebro/actions)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[🇬🇧 English version](/README.md)

</div>
---

HomeBro — это один файл Node (`server.mjs`) плюс `package.json`, из которого он читает свою
версию; его образ — `node:26-alpine` с двумя скопированными файлами: больше ничего не
устанавливается.

## Эндпоинты

| Метод | Путь          | Что делает                                                    |
| ----- | ------------- | ------------------------------------------------------------- |
| GET   | `/health`     | Живость: `{status:"ok"}`; с токеном добавляется идентичность. |
| GET   | `/metrics`    | Метрики хоста (форма ответа — ниже).                          |
| *     | всё остальное | Проксируется в Docker API (только чтение, см. ниже).          |

`/metrics` отвечает в той же форме, что и собственный хост HomeHub, поэтому виджет System
может обращаться к агенту вместо того, чтобы читать `/proc` самому:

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

Поля `network` и `tempC` равны `null`, когда хост их не сообщает (при первом чтении ещё нет
предыдущего среза для скорости, а у хоста без термозоны нет температуры).

Каждый другой путь проксируется в Docker-сокет: `GET` всегда (чтобы виджет Containers мог
перечислять, просматривать контейнеры и читать статистику), а `POST` — только для
`/containers/<id>/(start|stop|restart)` и только при `AGENT_ALLOW_ACTIONS=1`.

## Окружение

Имена переменных сохраняют префикс `AGENT_` от времён HomeHub Agent, поэтому существующая
установка не меняет ничего, кроме имени образа.

| Переменная            | По умолчанию                  | Значение                                                                                                                                                       |
| --------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AGENT_PORT`          | `9101`                        | Порт, на котором слушает агент.                                                                                                                                |
| `AGENT_TOKEN`         | _(пусто)_                     | Общий секрет. Если задан, каждый запрос, кроме публичного `/health`, требует `Authorization: Bearer <токен>` (или `?token=`). Без него агент открыт всей сети. |
| `AGENT_HOST_ROOT`     | `/host`                       | Где корень хоста смонтирован только для чтения, чтобы можно было перечислить все диски.                                                                        |
| `AGENT_ALLOW_ACTIONS` | _(выключено)_                 | `1` разрешает действия start/stop/restart над контейнерами.                                                                                                    |
| `DOCKER_HOST`         | `unix:///var/run/docker.sock` | Эндпоинт Docker API: `unix://<путь>` или `http://<хост>:<порт>`.                                                                                               |

### Токен

Выдавать нечего: токен **выбираете вы сами**. Возьмите длинную случайную строку, задайте её
как `AGENT_TOKEN` на хосте и вставьте то же значение в подключение HomeHub (провайдер
«HomeBro»). Обе стороны только сравнивают значения, поэтому они должны совпадать — больше
ничего.

```bash
openssl rand -hex 32
```

Чтобы заменить токен позже, отредактируйте `AGENT_TOKEN` в compose-файле (или в `.env`
рядом с ним), выполните `docker compose up -d` и обновите секрет подключения в HomeHub.
Пустой токен делает агента открытым всем, кто может достучаться до порта, поэтому он
предназначен только для доверенной сети.

`/health` — единственный публичный путь: без токена он отвечает `{status:"ok"}` (только
живость), поэтому простая проверка покажет агента живым и при неверном секрете — за данными
придёт 401.

Агент говорит по обычному HTTP, токен передаётся открытым текстом: держите его в доверенной
сети или за TLS-прокси/VPN. Предпочитайте `Authorization: Bearer` вместо `?token=`: URL легко
утекает в логи прокси и браузера (сам агент вырезает токен из своего лога).

## Запуск

Образ публикуется в GitHub Container Registry для **linux/amd64 и linux/arm64**: стабильный
тег `vX.Y.Z` публикует `X.Y.Z`, `X.Y` и `latest`, а бета `vX.Y.Z-beta.N` — только
prerelease-тег и не двигает `latest`:

```bash
docker pull ghcr.io/john710/homebro:latest
```

Или соберите сами (контекст — этот репозиторий):

```bash
docker build -t ghcr.io/john710/homebro:latest .
```

Запуск (то же самое в compose-форме — см. `docker-compose.yml`):

```bash
docker run -d --name homebro --restart unless-stopped -p 9101:9101 \
  --read-only --cap-drop ALL --security-opt no-new-privileges \
  -e AGENT_TOKEN="<long random string>" \
  -v /:/host:ro \
  -v /var/run/docker.sock:/var/run/docker.sock:ro \
  --group-add "$(getent group docker | cut -d: -f3)" \
  ghcr.io/john710/homebro:latest
```

`--group-add` нужен только для Docker-части: сокет принадлежит `root:docker`, а агент
работает от обычного пользователя.

Пример `docker-compose.yml` закрыт по умолчанию: он не запустится, пока `AGENT_TOKEN` пуст.
Задайте его в `.env` рядом с compose-файлом (см. `.env.example`). Сам агент по-прежнему
умеет работать без токена в доверенной сети — для этого уберите проверку `:?` из compose-файла.

## Подключение к HomeHub

1. В HomeHub откройте **Подключения** и добавьте провайдера **HomeBro**.
2. Базовый URL — адрес агента, например `http://raspberry.local:9101`.
3. Секрет — значение `AGENT_TOKEN` (оставьте пустым, если у агента нет токена).
4. Выберите тип машины (сервер, Raspberry Pi, NAS, роутер, компьютер, ноутбук, другое)
   и, если хотите, загрузите свою иконку.
5. В виджете **System** выберите этот хост (вместо «Этот хост»); виджет **Containers**
   принимает то же подключение.

## Проверки

```bash
npm ci
npm test
```

`npm test` — это проверка Biome плюс smoke-тесты из `tests/`: они поднимают сервер на
свободном порту и покрывают health, метрики, отказы по токену, обход путей, отказы фасада
Docker, включённые действия над контейнерами и вырезание токена из лога.

## Лицензия

MIT.
