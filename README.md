# Quanty Hub (T-30)

Одно Node 24 / TypeScript приложение (запуск `.ts` напрямую через встроенный type stripping, без сборки), хостинг Railway.

| Часть | Где |
|---|---|
| Веб-дашборд (тёмная фиолетовая тема) | `/` |
| Telegram Mini App | `/app` |
| Telegram-бот @Quanty101bot (webhook) | `POST /tg/webhook` |
| API ноутбука | `POST /api/heartbeat` (заголовок `X-Laptop-Key`) |
| Discord-бот | `src/discord.ts`, включается только при `DISCORD_BOT_TOKEN` |

Хранилище — SQLite (`node:sqlite`) на Railway volume `/data`.

## Переменные окружения

| Имя | Назначение |
|---|---|
| `TELEGRAM_BOT_TOKEN` | необязательно: токен бота. С ним — полный режим (HMAC initData, прямые вызовы API, авто-setWebhook при старте) |
| `TELEGRAM_BOT_ID` | id бота (публичная часть токена до `:`). Без токена бот работает в режиме webhook-reply: отвечает телом ответа на webhook, initData проверяется по Ed25519-подписи Telegram |
| `TELEGRAM_WEBHOOK_SECRET` | `secret_token` webhook, проверяется по заголовку `X-Telegram-Bot-Api-Secret-Token` |
| `OWNER_TELEGRAM_ID` | Telegram id владельца (Quanty). `/status`, `/tasks` и управление голосованием только для него |
| `OWNER_DISCORD_ID` | необязательно: Discord id владельца; без него /status и /tasks в Discord никому не отвечают |
| `ADMIN_TOKEN` | секрет для управления в дашборде (кнопка «Админ») и `/api/admin/*` |
| `LAPTOP_KEY` | ключ для `POST /api/heartbeat` |
| `DISCORD_BOT_TOKEN` | необязательно, включает Discord-бота (`/vote`, `/status`, `/tasks`) |
| `PUBLIC_URL` | необязательно; по умолчанию `https://$RAILWAY_PUBLIC_DOMAIN` |
| `DATA_DIR` | папка БД, по умолчанию `/data` в Docker |
| `BACKUP_ENABLED` | ежедневный снимок SQLite. По умолчанию включён; `0` выключает только расписание, ручной запуск остаётся |
| `BACKUP_AT` | время снимка `ЧЧ:ММ` в Екатеринбурге (UTC+5), по умолчанию `04:00` |
| `BACKUP_KEEP` | сколько файлов хранить в каталоге бэкапов, по умолчанию `7` (от 1 до 100) |
| `BACKUP_DIR` | каталог копий, по умолчанию `$DATA_DIR/backups` (на Railway это `/data/backups`, тот же volume) |
| `BACKUP_SEND_TELEGRAM` | `1` — отправить файл бэкапа владельцу в Telegram. По умолчанию выключено |
| `MONITOR_ALERTS` | алерт владельцу в Telegram при ошибках и падении. По умолчанию включён, если заданы токен и `OWNER_TELEGRAM_ID`; `0` выключает |
| `MONITOR_ALERT_COOLDOWN_SEC` | пауза для одного и того же текста, по умолчанию `900` |
| `MONITOR_ALERT_MAX_PER_HOUR` | сколько алертов за час, по умолчанию `5` |

Если `TELEGRAM_BOT_TOKEN` задан, при старте сервис сам вызывает `setWebhook` (с `secret_token`), `setMyCommands` и `setChatMenuButton` (кнопка меню → Mini App). Без токена это делается один раз скриптом `scripts/telegram-setup.mjs` там, где токен есть.

## API

- `GET /api/health`
- `GET /api/poll` — варианты и голоса (с заголовком `X-Telegram-Init-Data` ещё и `myVote`)
- `POST /api/vote` `{optionId}` — только из Mini App, initData проверяется по HMAC-SHA256; один голос на пользователя (повторный голос меняет выбор)
- `GET /api/me` — `{ owner, user }` по initData
- `GET /api/status`, `GET /api/tasks` — только владелец (проверенный initData) или `Authorization: Bearer ADMIN_TOKEN`; иначе 403
- Админ (`Authorization: Bearer <ADMIN_TOKEN>` или initData владельца): `POST /api/admin/options`, `DELETE /api/admin/options/:id`, `POST /api/admin/votes/reset`, `POST /api/admin/tasks`, `PATCH /api/admin/tasks/:id` `{status: todo|doing|done}`, `DELETE /api/admin/tasks/:id`
- `GET /api/admin/metrics` — аптайм, размер БД, ошибки публикаций, режим Telegram, состояние Discord, последний бэкап
- `GET /api/admin/backups`, `POST /api/admin/backups` (снимок сейчас), `GET /api/admin/backups/<имя>` (скачать файл)

## Бэкапы

Раз в сутки, в `BACKUP_AT` по Екатеринбургу, сервис делает консистентный снимок `VACUUM INTO` (только зафиксированные данные, вместе с WAL) и кладёт `quanty-ГГГГММДД-ЧЧММСС.db` в `BACKUP_DIR`. Старые файлы сверх `BACKUP_KEEP` удаляются. Если процесс поднялся уже после сегодняшнего слота и снимка за этот слот ещё нет, он снимается вскоре после старта, затем снова ждёт следующий день. Повтор при ошибке — через минуту.

`BACKUP_SEND_TELEGRAM=1` отправляет файл владельцу (`OWNER_TELEGRAM_ID`). Флаг по умолчанию выключен. Файл больше 49 МБ в Telegram не уходит, локальная копия остаётся.

Ручной снимок: `POST /api/admin/backups` с тем же доступом, что и остальные `/api/admin/*`.

### Восстановление

Скрипт `scripts/restore-sqlite.mjs` только проверяет бэкап (`integrity_check`) и копирует его в `<DATA_DIR>/restore/quanty.db`, если этого файла ещё нет. Живую `quanty.db` он не перезаписывает и WAL не удаляет.

```bash
node scripts/restore-sqlite.mjs /data/backups/quanty-20261128-040000.db --data-dir /data
```

Дальше вручную, после остановки сервиса:

1. Останови quanty-hub.
2. Сохрани текущую базу: `cp -a /data/quanty.db /data/quanty.db.before-restore`
3. Убери журнал, иначе SQLite смешает его с новой базой: `rm -f /data/quanty.db-wal /data/quanty.db-shm`
4. Подмени файл: `cp -a /data/restore/quanty.db /data/quanty.db`
5. Запусти сервис и проверь `GET /api/health` и данные.

Точные команды скрипт печатает с твоими путями.

## Мониторинг

`GET /api/admin/metrics` (только владелец или `ADMIN_TOKEN`) отдаёт аптайм, размер `quanty.db` вместе с WAL, число сорвавшихся отложенных постов, неудачные кросспосты в Discord за сутки, последние события, режим Telegram и состояние Discord.

Алерт в Telegram владельцу уходит при сбое публикации арта, обрыве Discord, ошибке `setWebhook`, неудачном бэкапе и если процесс поднялся без чистого завершения (падение или SIGKILL). Одинаковый текст молчит `MONITOR_ALERT_COOLDOWN_SEC`, а всего за час не больше `MONITOR_ALERT_MAX_PER_HOUR`. Книга алертов лежит в базе, поэтому цикл перезапусков не шлёт сообщение на каждый старт. `SIGTERM` и `SIGINT` помечают выход чистым и останавливают процесс. Ошибки очереди постов по-прежнему приходят отдельным сообщением от планировщика и в метрики попадают без второго алерта.

## Ноутбук

См. [agent/README.md](agent/README.md) — скрипт `agent/laptop-heartbeat.ps1`.

## Локально

```bash
npm install
ADMIN_TOKEN=x LAPTOP_KEY=y DATA_DIR=./data npm start   # http://localhost:8080
npm test
```

Проверка бэкапа и метрик (сервис уже запущен с `ADMIN_TOKEN=x`):

```bash
curl -s -H "Authorization: Bearer x" -X POST http://localhost:8080/api/admin/backups
curl -s -H "Authorization: Bearer x" http://localhost:8080/api/admin/backups
curl -s -H "Authorization: Bearer x" http://localhost:8080/api/admin/metrics
node scripts/restore-sqlite.mjs ./data/backups/quanty-ГГГГММДД-ЧЧММСС.db --data-dir ./data
```

Последняя команда только готовит `./data/restore/quanty.db` и печатает ручные шаги. Файл `./data/quanty.db` она не меняет.

## Доступ

Голосовать и смотреть итоги могут все. Статус ноутбука, задачи и управление голосованием — только владелец: в боте по `OWNER_TELEGRAM_ID`, в Mini App по проверенному `initData`, на веб-дашборде после ввода `ADMIN_TOKEN`.
