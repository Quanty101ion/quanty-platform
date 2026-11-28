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
| `ADMIN_TOKEN` | секрет для управления в дашборде (кнопка «Админ») и `/api/admin/*` |
| `LAPTOP_KEY` | ключ для `POST /api/heartbeat` |
| `DISCORD_BOT_TOKEN` | необязательно, включает Discord-бота (`/vote`, `/status`, `/tasks`) |
| `PUBLIC_URL` | необязательно; по умолчанию `https://$RAILWAY_PUBLIC_DOMAIN` |
| `DATA_DIR` | папка БД, по умолчанию `/data` в Docker |

Если `TELEGRAM_BOT_TOKEN` задан, при старте сервис сам вызывает `setWebhook` (с `secret_token`), `setMyCommands` и `setChatMenuButton` (кнопка меню → Mini App). Без токена это делается один раз скриптом `scripts/telegram-setup.mjs` там, где токен есть.

## API

- `GET /api/health`
- `GET /api/poll` — варианты и голоса (с заголовком `X-Telegram-Init-Data` ещё и `myVote`)
- `POST /api/vote` `{optionId}` — только из Mini App, initData проверяется по HMAC-SHA256; один голос на пользователя (повторный голос меняет выбор)
- `GET /api/status`, `GET /api/tasks`
- Админ (`Authorization: Bearer <ADMIN_TOKEN>`): `POST /api/admin/options`, `DELETE /api/admin/options/:id`, `POST /api/admin/votes/reset`, `POST /api/admin/tasks`, `PATCH /api/admin/tasks/:id` `{status: todo|doing|done}`, `DELETE /api/admin/tasks/:id`

## Ноутбук

См. [agent/README.md](agent/README.md) — скрипт `agent/laptop-heartbeat.ps1`.

## Локально

```bash
npm install
ADMIN_TOKEN=x LAPTOP_KEY=y DATA_DIR=./data npm start   # http://localhost:8080
npm test
```
