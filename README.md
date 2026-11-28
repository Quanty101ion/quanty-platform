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
| `ADMIN_TOKEN` | секрет для управления в дашборде (кнопка «Админ») и `/api/admin/*`. Также подходит для `POST /api/publish-art` |
| `PUBLISH_KEY` | необязательно: отдельный секрет только для `POST /api/publish-art` и `POST /api/publish-art/:id/x-url`. К остальной админке доступа не даёт |
| `PUBLISH_QUEUE_MS` | необязательно: период планировщика календаря артов в миллисекундах (по умолчанию 20000, от 5000 до 600000) |
| `LAPTOP_KEY` | ключ для `POST /api/heartbeat` |
| `DISCORD_BOT_TOKEN` | необязательно, включает Discord-бота (`/vote`, `/status`, `/tasks`) |
| `DISCORD_LEVEL_ROLES` | необязательно: роли за уровни, `уровень:roleId` через запятую, напр. `5:123…,10:456…`. Держится только высшая достигнутая роль. Боту нужно право Manage Roles, его роль — выше этих ролей |
| `DISCORD_CHAMPION_ROLE_ID` | необязательно: роль «Чемпион недели», каждый понедельник переходит к №1 прошлой недели |
| `DISCORD_GUILD_ID` | необязательно: сервер для ролей (по умолчанию первый сервер бота) |
| `PUBLIC_URL` | необязательно; по умолчанию `https://$RAILWAY_PUBLIC_DOMAIN` |
| `DATA_DIR` | папка БД, по умолчанию `/data` в Docker |
| `GALLERY_ART_OF_DAY_POST` | необязательно: `1` / `true` / `yes` — один раз в сутки постить арт дня в привязанный канал. Пусто — не постить |
| `VOTE_MIN_ACCOUNT_AGE_HOURS` | необязательно, по умолчанию `0` (проверка выключена). Сколько часов аккаунту, чтобы голосовать в опросах, за идеи и в конкурсах. Discord — по snowflake, Telegram — с первого визита |
| `POLL_MEMBERS_ONLY` | необязательно, по умолчанию `1`: у `sendPoll` в канал ставится `members_only`, если Bot API его принимает |

Если `TELEGRAM_BOT_TOKEN` задан, при старте сервис сам вызывает `setWebhook` (с `secret_token`), `setMyCommands` и `setChatMenuButton` (кнопка меню → Mini App). Без токена это делается один раз скриптом `scripts/telegram-setup.mjs` там, где токен есть.

## API

- `GET /api/health`
- `GET /api/poll` — варианты и голоса (с заголовком `X-Telegram-Init-Data` ещё и `myVote`)
- `POST /api/vote` `{optionId}` — только из Mini App, initData проверяется по HMAC-SHA256; один голос на пользователя (повторный голос меняет выбор)
- `GET /api/me` — `{ owner, user }` по initData
- `GET /api/status`, `GET /api/tasks` — только владелец (проверенный initData) или `Authorization: Bearer ADMIN_TOKEN`; иначе 403
- Админ (`Authorization: Bearer <ADMIN_TOKEN>` или initData владельца): `POST /api/admin/options`, `DELETE /api/admin/options/:id`, `POST /api/admin/votes/reset`, `POST /api/admin/tasks`, `PATCH /api/admin/tasks/:id` `{status: todo|doing|done}`, `DELETE /api/admin/tasks/:id`

- Сообщество (см. [docs/community.md](docs/community.md)): `GET /api/top?period=week|all` (публично, без id), `GET /api/profile`, `POST /api/link-code`, `POST /api/xp-optout` `{off}` — по initData
- Галерея (см. [docs/gallery-api.md](docs/gallery-api.md)): `GET /api/gallery`, `GET /api/gallery/tags`, `GET /api/gallery/art-of-day`, `GET /api/gallery/:id`, `POST`/`DELETE /api/gallery/:id/like`, `POST /api/gallery/:id/share`
- Опросы, идеи и конкурсы (см. [docs/votes.md](docs/votes.md)): `GET /api/polls`, `GET /api/polls/:id`, `POST /api/polls/:id/vote` `{optionIds}`, `POST /api/polls/:id/options` `{title}`, `GET /api/ideas`, `POST /api/ideas/:id/vote`, `GET /api/contests`, `GET /api/contests/:id`, `POST /api/contests/:id/entries` `{title,body}`, `POST /api/contests/:id/vote` `{entryId}`. Голос — из Mini App (initData). Админ: `POST /api/admin/polls`, `POST /api/admin/polls/:id/close`, `POST /api/admin/polls/:id/channel` (sendPoll), `POST /api/admin/ideas/:id/close`, `POST /api/admin/contests`, `POST /api/admin/contests/:id/phase` `{phase}`, `POST /api/admin/contests/:id/jury` `{userKey,on}`, `POST /api/admin/contests/:id/entries/:eid/reject`

## Публикация артов

`POST /api/publish-art` публикует картинку без подписи: сначала в Telegram-канал, затем тот же файл в Discord-канал из `/setchannel`. Дедуп 24 часа, лимит 30 публикаций в час, ответ `{ ok, id, telegram, discord }`. Авторизация: `Authorization: Bearer` с `ADMIN_TOKEN` или `PUBLISH_KEY`.

Очередь на одобрение и календарь в админке дашборда вызывают тот же `publishPlainArt`. Время календаря — Екатеринбург (UTC+5). Запланированные арты лежат в SQLite (`art_inbox`) и публикуются процессом после перезапуска.

Миграции схемы (`schema_migrations`) только вперёд: каждая версия применяется один раз и не откатывается. Старые строки сохраняются, новые колонки добавляются со значением по умолчанию.

Слот, который пропущен больше чем на сутки, помечается «просрочено» и сам не публикуется. Сетевая ошибка после отправки тоже не повторяется: арт помечается failed с текстом «проверь канал». Повтор есть только у ответа Telegram 429 и ждёт `retry_after`. Лимит 30 публикаций в час слот не сжигает: `next_try` сдвигается на момент, когда освободится место. Картинки в `failed` хранятся 7 суток, потом байты стираются.

- `POST /api/admin/inbox` — загрузить один или несколько артов (multipart-поле `image`, можно несколько, либо JSON `{ image }` / `{ images: [] }`, заметка `note` в канал не уходит)
- `GET /api/admin/inbox` — очередь: `pending`, `failed`, `scheduled`
- `GET /api/admin/inbox/:id/image` — превью
- `POST /api/admin/inbox/:id/approve` — опубликовать сейчас (`?force=1` повторяет дубликат)
- `POST /api/admin/inbox/:id/reject` — отклонить
- `POST /api/admin/inbox/:id/schedule` `{ when: "2026-11-29T20:30" }` — поставить или перенести (локальное время Екатеринбурга)
- `POST /api/admin/inbox/:id/cancel` — снять с календаря обратно в очередь на одобрение
- `POST /api/publish-art/:id/x-url` `{ url }` — ссылка на пост в X после публикации (`PUBLISH_KEY`, `ADMIN_TOKEN` или initData владельца). Пустая строка стирает ссылку. Сам пост в X пишет внешний ассистент
- `GET /api/admin/publish-stats?days=14&live=1` — сколько опубликовано по дням и каналам, ошибки, просмотры/реакции где они уже известны. `live=1` запрашивает реакции Discord по сохранённому id сообщения

Просмотры и реакции Telegram берутся из обновлений `channel_post` и `message_reaction_count`: Bot API не отдаёт историю просмотров. У обычных сообщений Discord просмотров нет.

## Ноутбук

См. [agent/README.md](agent/README.md) — скрипт `agent/laptop-heartbeat.ps1`.

## Локально

```bash
npm install
ADMIN_TOKEN=x LAPTOP_KEY=y DATA_DIR=./data npm start   # http://localhost:8080
npm test
```

## Доступ

Голосовать и смотреть итоги могут все. Статус ноутбука, задачи и управление голосованием — только владелец: в боте по `OWNER_TELEGRAM_ID`, в Mini App по проверенному `initData`, на веб-дашборде после ввода `ADMIN_TOKEN`.
