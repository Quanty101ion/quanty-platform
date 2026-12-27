# Quanty Hub (T-30)

Одно Node 24 / TypeScript приложение (запуск `.ts` напрямую через встроенный type stripping, без сборки), хостинг Railway.

| Часть | Где |
|---|---|
| Веб-дашборд (тёмная фиолетовая тема) | `/` |
| Telegram Mini App | `/app` |
| Telegram-бот @Quanty101bot (webhook) | `POST /tg/webhook` |
| API ПК | `POST /api/heartbeat` (заголовок `X-Laptop-Key`) |
| Discord-бот | `src/discord.ts`, включается только при `DISCORD_BOT_TOKEN` |

Хранилище — SQLite (`node:sqlite`) на Railway volume `/data`.

## Переменные окружения

| Имя | Назначение |
|---|---|
| `TELEGRAM_BOT_TOKEN` | необязательно: токен бота. С ним — полный режим (HMAC initData, прямые вызовы API, авто-setWebhook при старте) |
| `TELEGRAM_BOT_ID` | id бота (публичная часть токена до `:`). Без токена бот работает в режиме webhook-reply: отвечает телом ответа на webhook, initData проверяется по Ed25519-подписи Telegram |
| `TELEGRAM_WEBHOOK_SECRET` | `secret_token` webhook, проверяется по заголовку `X-Telegram-Bot-Api-Secret-Token` |
| `OWNER_TELEGRAM_ID` | Telegram id владельца (Quanty). `/status`, `/tasks`, `/orders`, `/weektop` и управление голосованием только для него |
| `OWNER_DISCORD_ID` | необязательно: Discord id владельца; без него /status и /tasks в Discord никому не отвечают |
| `ADMIN_TOKEN` | секрет для управления в дашборде (кнопка «Админ») и `/api/admin/*`. Также подходит для `POST /api/publish-art` |
| `QH_DESKTOP_MONITOR_TOKEN` | необязательно: отдельный ключ только для чтения `GET /api/desktop/metrics`. 43–128 символов `A–Z a–z 0–9 _ -`. Пусто или недопустимое значение — маршрут отвечает 404. Нельзя совпадать с `ADMIN_TOKEN` и другими секретами |
| `PUBLISH_KEY` | необязательно: отдельный секрет только для `POST /api/publish-art` и `POST /api/publish-art/:id/x-url`. К остальной админке доступа не даёт |
| `PUBLISH_QUEUE_MS` | необязательно: период планировщика календаря артов в миллисекундах (по умолчанию 20000, от 5000 до 600000) |
| `LAPTOP_KEY` | ключ для `POST /api/heartbeat` |
| `DISCORD_BOT_TOKEN` | необязательно, включает Discord-бота (`/vote`, `/status`, `/tasks`) |
| `DISCORD_LEVEL_ROLES` | необязательно: роли за уровни, `уровень:roleId` через запятую, напр. `5:123…,10:456…`. Держится только высшая достигнутая роль. Боту нужно право Manage Roles, его роль — выше этих ролей |
| `DISCORD_CHAMPION_ROLE_ID` | необязательно: роль «Чемпион недели», каждый понедельник переходит к №1 прошлой недели |
| `DISCORD_GUILD_ID` | необязательно: сервер для ролей (по умолчанию первый сервер бота) |
| `DISCORD_PRIVILEGED_INTENTS` | необязательно: `0` — не просить Server Members / Message Content. По умолчанию просит, а если они выключены в Developer Portal, бот сам переподключается без них (без приветствия в ЛС и идей из обычных сообщений) |
| `DISCORD_AUTO_ROLES` | необязательно: `0` — не создавать роли сами. По умолчанию бот создаёт «✅ Участник / Member», «🔞 18+» и роли уровней, если их нет |
| `DISCORD_MEMBER_ROLE_ID`, `DISCORD_ADULT_ROLE_ID` | необязательно: id ролей вместо поиска по имени |
| `DISCORD_ART_CHANNEL_ID`, `DISCORD_ANNOUNCE_CHANNEL_ID`, `DISCORD_IDEAS_CHANNEL_ID`, `DISCORD_RULES_CHANNEL_ID`, `DISCORD_GENERAL_CHANNEL_ID` | необязательно: id каналов; по умолчанию ищутся по имени (#арты, #объявления, #идеи-артов, #правила, #основной) |
| `DISCORD_ART_OF_WEEK_AT` | необязательно: когда «Арт недели», формат как `GALLERY_WEEK_TOP_AT`, по умолчанию `sun 20:30` (Екатеринбург). `DISCORD_ART_OF_WEEK=0` выключает |
| `PUBLIC_URL` | необязательно; по умолчанию `https://$RAILWAY_PUBLIC_DOMAIN` |
| `DATA_DIR` | папка БД, по умолчанию `/data` в Docker |
| `GALLERY_ART_OF_DAY_POST` | необязательно: `1` / `true` / `yes` — один раз в сутки постить арт дня в привязанный канал. Пусто — не постить |
| `GALLERY_WEEK_TOP_AT` | когда считать топ артов недели, Екатеринбург (UTC+5). По умолчанию `sun 20:00`. Формат: `sun 20:00`, `0 20:00`, `вс 20:00`. Пустое или кривое значение — воскресенье 20:00 |
| `GALLERY_WEEK_TOP_N` | сколько артов в топе, по умолчанию `5` (от 1 до 10) |
| `GALLERY_WEEK_TOP` | пусто — планировщик включён. `0` выключает только расписание, `/weektop now` остаётся |
| `X_API_KEY`, `X_API_SECRET`, `X_ACCESS_TOKEN`, `X_ACCESS_TOKEN_SECRET` | необязательно, все четыре: после поста в Telegram отправить ту же подборку в X. Нет любого — шаг пропускается, в логе `X post skipped`. Значения не пишутся в лог |
| `X_ART_AUTOPOST` | необязательно: `1` — каждый опубликованный арт (сразу, из очереди на одобрение, из календаря и из «Очереди публикаций») после Telegram и Discord уходит в X той же картинкой. Нужны те же четыре `X_API_*`. По умолчанию выключено, чтобы не задвоить пост, сделанный вручную. Если при публикации передан `x_url`, X пропускается. Картинка до 5 МБ (лимит X). Ошибка X пост в Telegram/Discord не отменяет: она в `publish_errors` (этап `x`) и алертом владельцу; ссылка на пост пишется в `x_url` |
| `X_ART_TEXT` | необязательно: текст под картинкой в X (до 280 символов). Пусто — только картинка, как в Telegram |
| `VK_APP_ID` | необязательно: id приложения VK ID, по умолчанию `54993343`. Владелец открывает `/vk/connect` с `ADMIN_TOKEN`, входит через OneTap; код обменивается на сервере (PKCE). Токены хранятся в SQLite и обновляются через refresh_token. Запрашиваются доступы `wall photos groups`. Для поста обязательны `wall` и `photos`; без `groups` публикация всё равно пробуется. `offline` не запрашивается: долгий доступ через refresh_token |
| `VK_SERVICE_TOKEN` | необязательно: сервисный ключ, если приложение VK ID конфиденциальное |
| `VK_PUBLISH_GROUP_ID` | необязательно: числовой id сообщества для стены, по умолчанию `240416218` (Quanty family) |
| `VK_ART_AUTOPOST` | необязательно: `0` выключает автопост на стену VK. Пока задан токен, каждый опубликованный арт после Telegram/Discord/X уходит на стену той же картинкой. Ошибка VK остальные площадки не отменяет |
| VK backfill | Якорь: на VK уже посты Telegram 601–610. Бэкафилл — одиночные арты @Quanty_family из `VK_BACKFILL_RANGES` (по умолчанию `611-710,716-745,747-756`). Удалённый пост канала пропускается. Новые id дописываются в конец уже идущей очереди. `GET /api/admin/vk/backfill` — превью. Картинка из Hub по Telegram message id, иначе из поста канала. Пост в VK без текста: подпись остаётся в Telegram и X. `POST /api/admin/vk/backfill/start` `{confirm:true}` запускает, `POST .../pause` ставит на паузу. Сама не стартует. Не больше 40 постов за скользящие 24 часа. Пауза между постами — `VK_BACKFILL_SPACING_MS` (по умолчанию 2 минуты). Очередь проверяется каждые 15 секунд. При flood control или captcha VK строка остаётся pending и повторяется позже |
| `ART_ORDER_MAX_OPEN` | необязательно, по умолчанию `3`: сколько заказов арта в статусе «новый» или «принят» может быть у одного пользователя |
| `ART_ORDER_RATE_MAX` | необязательно, по умолчанию `3`: сколько новых заказов за окно `ART_ORDER_RATE_WINDOW_MS` |
| `ART_ORDER_RATE_WINDOW_MS` | необязательно, по умолчанию `3600000` (час) |
| `VOTE_MIN_ACCOUNT_AGE_HOURS` | необязательно, по умолчанию `0` (проверка выключена). Сколько часов аккаунту, чтобы голосовать в опросах, за идеи и в конкурсах. Discord — по snowflake, Telegram — с первого визита |
| `POLL_MEMBERS_ONLY` | необязательно, по умолчанию `1`: у `sendPoll` в канал ставится `members_only`, если Bot API его принимает |
| `BACKUP_ENABLED` | ежедневный снимок SQLite. По умолчанию включён; `0` выключает только расписание, ручной запуск остаётся |
| `BACKUP_AT` | время снимка `ЧЧ:ММ` в Екатеринбурге (UTC+5), по умолчанию `04:00` |
| `BACKUP_KEEP` | сколько суточных снимков хранить, по умолчанию `7` (от 1 до 100) |
| `BACKUP_KEEP_MANUAL` | сколько ручных снимков (`quanty-manual-*.db`) хранить, по умолчанию `3`. Ручные не вытесняют суточные |
| `BACKUP_DIR` | каталог копий, по умолчанию `$DATA_DIR/backups` (на Railway это `/data/backups`, тот же volume) |
| `BACKUP_SEND_TELEGRAM` | `1` — отправить файл бэкапа владельцу в Telegram. По умолчанию выключено. Файл больше 49 МБ не отправляется |
| `BACKUP_S3_ENDPOINT` | необязательно: публичный https origin S3-совместимого бакета (бакет Railway тоже). Без четырёх `BACKUP_S3_*` внешняя копия не делается |
| `BACKUP_S3_BUCKET` | имя бакета. Вместе с endpoint и двумя ключами включает выгрузку снимка |
| `BACKUP_S3_ACCESS_KEY_ID` | ключ доступа к бакету. Не логируется |
| `BACKUP_S3_SECRET_ACCESS_KEY` | секрет бакета. Не логируется |
| `BACKUP_S3_REGION` | необязательно, по умолчанию `auto` |
| `BACKUP_S3_PREFIX` | необязательно: префикс ключа в бакете, например `quanty/` |
| `BACKUP_S3_URL_STYLE` | `virtual` (`https://<bucket>.<host>/key`) или `path`. По умолчанию `virtual` для бакетов Railway (`t3.storageapi.dev`, `storage.railway.app`), иначе `path` |
| `BACKUP_S3_KEEP` / `BACKUP_S3_KEEP_MANUAL` | сколько ежедневных / ручных снимков хранить в бакете, по умолчанию `14` / `5`; старые удаляются после успешной выгрузки |
| `RESTORE_ON_BOOT` | `1` — при старте подставить заранее подготовленную `$DATA_DIR/restore/quanty.db` (см. «Восстановление»). После старта убрать |
| `MONITOR_ALERTS` | алерт владельцу в Telegram при ошибках и падении. По умолчанию включён, если заданы токен и `OWNER_TELEGRAM_ID`; `0` выключает |
| `MONITOR_ALERT_COOLDOWN_SEC` | пауза для одного и того же текста, по умолчанию `900` |
| `MONITOR_ALERT_MAX_PER_HOUR` | сколько алертов за час, по умолчанию `5` |
| `MONITOR_STARTUP_NOTICE` | сообщение владельцу при каждом старте (деплой/рестарт, с коммитом). `0` выключает |
| `MONITOR_MEMORY_MB` | алерт, если RSS выше порога, по умолчанию `450` |
| `MONITOR_DISCORD_DOWN_SEC` | алерт, если Discord-бот не на связи дольше, по умолчанию `300` (и сообщение, когда вернулся) |
| `MONITOR_ERROR_BURST` | алерт, если ошибок за 10 минут не меньше, по умолчанию `10` |
| `MONITOR_BACKUP_STALE_HOURS` | алерт, если ежедневный бэкап в S3 не завершался успешно дольше стольких часов (S3 и `BACKUP_ENABLED` включены). По умолчанию `30`, `0` выключает. Без записи об успехе отсчёт идёт от старта процесса |
| `MONITOR_TG_FAIL_BURST` | алерт, если за 10 минут не доставлено столько запросов в Telegram, по умолчанию `5` |
| `WEEKLY_POLL` | `1` включает еженедельный опрос тем артов (TG + Discord). По умолчанию выключен |
| `WEEKLY_POLL_AT` | когда закрывать/создавать опрос, по умолчанию `mon 00:00` (Екатеринбург, ночь Вс→Пн) |
| `WEEKLY_POLL_TG_CHAT` / `WEEKLY_POLL_DC_CHANNEL_ID` | куда слать новый опрос, если не задан текущий; по умолчанию чат текущего опроса и #🗳голосования |
| `WEEKLY_POLL_MAX_IDEAS` / `WEEKLY_POLL_IDEA_DAYS` | сколько лучших идей из /idea брать (по умолчанию `4`) и за сколько дней (`14`) |

Если `TELEGRAM_BOT_TOKEN` задан, при старте сервис сам вызывает `setWebhook` (с `secret_token`), `setMyCommands` и `setChatMenuButton` (кнопка меню → Mini App). Без токена это делается один раз скриптом `scripts/telegram-setup.mjs` там, где токен есть.

## API

- `GET /api/health`
- `GET /api/desktop/metrics` — снимок для Windows-клиента: `capturedAt`, `startedAt`, `uptimeSec`, `memory.rssMb`, `memory.limitMb` (порог `MONITOR_MEMORY_MB`), `telegram.mode`, `telegram.lastUpdateAt`, `discord.configured`, `discord.state`, `alerts.enabled`. Нужен `Authorization: Bearer <QH_DESKTOP_MONITOR_TOKEN>`. Без ключа в конфиге — 404, чужой ключ — 401, не GET — 405, query — 400. Админ-ключ сюда не подходит
- `GET /api/poll` — варианты и голоса (с заголовком `X-Telegram-Init-Data` ещё и `myVote`)
- `POST /api/vote` `{optionId}` — только из Mini App, initData проверяется по HMAC-SHA256; один голос на пользователя (повторный голос меняет выбор)
- `GET /api/me` — `{ owner, user }` по initData
- `GET /api/orders` — свои заказы арта (только проверенный initData). `POST /api/orders` `{ kind, description, refUrl? }` — создать заказ без оплаты. `kind`: `portrait`, `full`, `scene`, `chibi`, `sticker`, `other`. Описание до 1000 символов, без HTML. Референс — необязательная http(s)-ссылка, не на частный адрес. Не больше `ART_ORDER_MAX_OPEN` открытых (новый или принятый) и не чаще `ART_ORDER_RATE_MAX` за окно. Владельцу уходит сообщение с кнопками «Принять / Отклонить / Готово»; при смене статуса пользователь получает сообщение в Telegram
- `GET /api/admin/orders`, `POST /api/admin/orders/:id/accept|reject|done` — список и смена статуса (владелец по initData или `ADMIN_TOKEN`). В боте то же список: `/orders`
- `GET /api/status`, `GET /api/tasks` — только владелец (проверенный initData) или `Authorization: Bearer ADMIN_TOKEN`; иначе 403
- Админ (`Authorization: Bearer <ADMIN_TOKEN>` или initData владельца): `POST /api/admin/options`, `DELETE /api/admin/options/:id`, `POST /api/admin/votes/reset`, `POST /api/admin/tasks`, `PATCH /api/admin/tasks/:id` `{status: todo|doing|done}`, `DELETE /api/admin/tasks/:id`
- `GET /api/admin/metrics` — аптайм, размер БД, ошибки публикаций, режим Telegram, состояние Discord, последний бэкап
- `GET /api/admin/backups`, `POST /api/admin/backups` (снимок сейчас), `GET /api/admin/backups/<имя>` (скачать файл)

## Бэкапы

Раз в сутки, в `BACKUP_AT` по Екатеринбургу, сервис делает консистентный снимок `VACUUM INTO` (только зафиксированные данные, вместе с WAL) во временный `*.db.tmp`, проверяет его `integrity_check` и переименовывает в `quanty-ГГГГММДД-ЧЧММСС.db` в `BACKUP_DIR`. Суточных файлов хранится `BACKUP_KEEP`. Если процесс поднялся уже после сегодняшнего слота и суточного снимка за этот слот ещё нет, он снимается вскоре после старта, затем снова ждёт следующий день. При ошибке повтор через 1, затем 5, затем каждые 30 минут; после успеха счётчик сбрасывается. Брошенные `*.db.tmp` старше часа удаляются перед следующим снимком.

Ручной снимок: `POST /api/admin/backups` с тем же доступом, что и остальные `/api/admin/*`. Он называется `quanty-manual-ГГГГММДД-ЧЧММСС.db` и ротируется отдельно (`BACKUP_KEEP_MANUAL`), так что серия ручных снимков не вытесняет суточные.

`BACKUP_SEND_TELEGRAM=1` отправляет файл владельцу (`OWNER_TELEGRAM_ID`). Флаг по умолчанию выключен. Файл больше 49 МБ в Telegram не уходит, локальная копия остаётся, владелец получает алерт. Загрузка не повторяется после таймаута (Telegram мог уже получить файл), повтор только если соединение не открылось.

Если заданы `BACKUP_S3_ENDPOINT`, `BACKUP_S3_BUCKET`, `BACKUP_S3_ACCESS_KEY_ID` и `BACKUP_S3_SECRET_ACCESS_KEY`, тот же файл после локального снимка кладётся в бакет (PUT, ключ `BACKUP_S3_PREFIX` + имя файла; адресация `BACKUP_S3_URL_STYLE`, после выгрузки старые снимки в бакете удаляются по `BACKUP_S3_KEEP`). Endpoint только публичный https: частные, loopback и link-local адреса отклоняются, редиректы не следуют. Неполный набор переменных или недоступный бакет не ломает локальный снимок: в логе будет `offbox failed` или `skipped`, владельцу уйдёт алерт при ошибке выгрузки. Без этих переменных внешняя копия не делается.

Снимки по-прежнему лежат на том же volume, что и база. От потери volume спасает внешняя копия (`BACKUP_S3_*`) или `BACKUP_SEND_TELEGRAM=1`, либо скачивание через `GET /api/admin/backups/<имя>`.

### Бэкап артов

Все арты Hub копируются в тот же бакет (`BACKUP_S3_*`), в `<префикс>arts/`:

- `arts/gallery/<id>.jpg` — опубликованные арты галереи. Берётся самая большая версия, которую хранит Telegram (Telegram пережимает фото, оригинала у Hub нет);
- `arts/inbox/<id>.<ext>` — арты в очереди на одобрение и в календаре, файл как загружен;
- `arts/manifest.json` — список: id, ключ, sha256, размер, дата, теги, ссылка на пост.

Каждый файл после PUT читается обратно (GET) и сверяется по sha256. Только тогда он считается сохранённым. Перед загрузкой листинг бакета сверяется с базой: пропавший объект или объект другого размера загружается заново. Ротация снимков `arts/` не трогает.

Запуск — после каждого успешного ежедневного снимка (`BACKUP_AT`). Загружаются только новые или непроверенные арты, до 200 за запуск. `ART_BACKUP=0` выключает автозапуск. Ошибка уходит владельцу алертом.

- `GET /api/admin/art-backup` — сколько артов, сколько проверено в бакете, ошибки, последний запуск
- `POST /api/admin/art-backup` — сохранить и проверить сейчас (`?verify=0` без сверки листинга)

Карточка «Бэкап артов» есть в Mini App (вкладка «Управление») и на дашборде.

### Восстановление на Railway

Остановленный сервис на Railway недоступен для shell, поэтому подмена делается при старте процесса, до открытия базы.

1. В работающем сервисе (`railway ssh` в quanty-hub) подготовь копию. Скрипт проверяет бэкап (заголовок SQLite и `integrity_check`), копирует его через временный файл в `/data/restore/quanty.db` и ничего не перезаписывает:
   ```bash
   node scripts/restore-sqlite.mjs /data/backups/quanty-20261128-040000.db --data-dir /data
   ```
2. Поставь переменную сервиса `RESTORE_ON_BOOT=1` (Railway перезапустит сервис; если нет — перезапусти сам).
3. При старте, до открытия базы, сервис ещё раз проверяет копию, переименовывает текущую базу вместе с `-wal`/`-shm` в `quanty.db.before-restore-<время>` (её можно открыть как есть) и переименовывает `restore/quanty.db` в `quanty.db`. Файл восстановления при этом исчезает, поэтому повторный старт ничего не подменит. Битая копия переименовывается в `restore/quanty.db.rejected-<время>`, живая база остаётся. В обоих случаях владельцу уходит алерт; ложного «перезапуск без чистого завершения» после восстановления нет.
4. Убери `RESTORE_ON_BOOT` и проверь `GET /api/health` и данные.

Без Railway (локально, сервис остановлен) достаточно тех же шагов 1–2 или ручной подмены, которую печатает скрипт.

## Мониторинг

### Надёжность и скорость / Reliability and speed

- Внешний бэкап обязателен: если `BACKUP_S3_ENDPOINT`, `BACKUP_S3_BUCKET`, `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY` не заданы или неверны, вотчер раз в `BACKUP_CONFIG_ALERT_HOURS` (24) шлёт алерт владельцу и в админ-чат (только имена переменных).
- Проверка восстановления: раз в `RESTORE_DRILL_DAYS` (7) новейший снимок открывается только для чтения, `integrity_check` + наличие основных таблиц. Итог в `/api/admin/metrics` (`backup.restoreDrill`), ошибка — алерт владельцу и в админ-чат.
- Время ответов: по маршрутам (id скрыты) p50/p95/max и медленные за `PERF_WINDOW_MIN` (15) мин в `/api/admin/metrics` (`perf`). Алерт, если p95 за 5 мин выше `MONITOR_SLOW_MS` (1500) при 20+ запросах; `POST /api/publish-art` в этот общий p95 не входит (в метриках остаётся) и имеет свой порог `MONITOR_PUBLISH_SLOW_MS` (15000).
- Кэш анонимных `GET /api/gallery`, `/api/gallery/tags`, `/api/gallery/week-top` на `PUBLIC_CACHE_SECONDS` (15 с, 0 = выкл.); любая запись в `/api/gallery*`, `/api/admin*`, `/api/publish*` его сбрасывает.
- Mini App, вкладка владельца: карточка «Сервер: скорость и бэкапы».


`GET /api/admin/metrics` (только владелец или `ADMIN_TOKEN`) отдаёт аптайм, размер `quanty.db` вместе с WAL, число сорвавшихся отложенных постов, неудачные кросспосты в Discord за сутки, последние события, режим Telegram и состояние Discord.

Алерт в Telegram владельцу уходит при сбое публикации арта, обрыве Discord, ошибке `setWebhook`, неудачном бэкапе и если процесс поднялся без чистого завершения (падение или SIGKILL). Одинаковый текст молчит `MONITOR_ALERT_COOLDOWN_SEC`, а всего за час не больше `MONITOR_ALERT_MAX_PER_HOUR`. Книга алертов лежит в базе, поэтому цикл перезапусков не шлёт сообщение на каждый старт. `SIGTERM` и `SIGINT` обрабатывает общий drain из `server.ts`: хуки `onShutdown` останавливают таймер бэкапа и heartbeat и помечают выход чистым до закрытия базы. Необработанное исключение и необработанный отказ промиса (`unhandledRejection`) считаются падением, как в Node по умолчанию: алерт, тот же drain, `exit 1`, чтобы Railway перезапустил сервис (`ON_FAILURE`); такой выход не помечается чистым. Тексты логов, событий, метрик и алертов проходят через `redact` (значения секретов из env и всё, похожее на токен бота). Ошибки очереди постов по-прежнему приходят отдельным сообщением от планировщика и в метрики попадают без второго алерта.

- Сообщество (см. [docs/community.md](docs/community.md)): `GET /api/top?period=week|all` (публично, без id), `GET /api/profile`, `POST /api/link-code`, `POST /api/xp-optout` `{off}` — по initData
- Галерея (см. [docs/gallery-api.md](docs/gallery-api.md)): `GET /api/gallery`, `GET /api/gallery/tags`, `GET /api/gallery/art-of-day`, `GET /api/gallery/week-top`, `GET /api/gallery/:id`, `POST`/`DELETE /api/gallery/:id/like`, `POST /api/gallery/:id/share`, `GET`/`POST /api/gallery/:id/reactions`, `GET`/`POST /api/gallery/:id/comments`, `DELETE /api/gallery/:id/comments/:commentId`
- Опросы, идеи и конкурсы (см. [docs/votes.md](docs/votes.md)): `GET /api/polls`, `GET /api/polls/:id`, `POST /api/polls/:id/vote` `{optionIds}`, `POST /api/polls/:id/options` `{title}`, `GET /api/ideas`, `POST /api/ideas/:id/vote`, `GET /api/contests`, `GET /api/contests/:id`, `POST /api/contests/:id/entries` `{title,body}`, `POST /api/contests/:id/vote` `{entryId}`. Голос — из Mini App (initData). Админ: `POST /api/admin/polls`, `POST /api/admin/polls/:id/close`, `POST /api/admin/polls/:id/channel` (sendPoll), `POST /api/admin/ideas/:id/close`, `POST /api/admin/contests`, `POST /api/admin/contests/:id/phase` `{phase}`, `POST /api/admin/contests/:id/jury` `{userKey,on}`, `POST /api/admin/contests/:id/entries/:eid/reject`

## Сайт-портфолио

Публичная страница `/portfolio` (`https://quanty-hub-production.up.railway.app/portfolio`): галерея артов и ссылки на Telegram, Discord, X, Instagram и VK «Quanty family». Тексты RU/EN (переключатель, `?lang=en`), оформление как у Mini App. Telegram не нужен.

Без 18+: по умолчанию (`PORTFOLIO_MODE=curated`) на сайте только арты, которые владелец отметил в карточке «Сайт-портфолио» (Mini App → Управление, или дашборд). Скрытые в галерее арты и арты с тегами 18+ (`nsfw`, `spicy`, `18plus`, `r18`, `lewd`, `nude`, `explicit`, `хентай`… и всё, что их содержит, плюс `PORTFOLIO_BLOCK_TAGS`) не показываются никогда, даже если отмечены. `PORTFOLIO_MODE=all` показывает все видимые арты без таких тегов.

- `GET /api/portfolio?page=` — публично: арты страницы (24), `total`, `hasMore`, `links`
- `GET /api/portfolio/:id/thumb|image` — картинка, только для арта, который сейчас на сайте (иначе 404)
- `GET /api/admin/portfolio`, `POST /api/admin/portfolio` `{ ids: [..], on: true|false }` — владелец

Ссылки можно переопределить: `PORTFOLIO_TELEGRAM_URL` (по умолчанию канал, привязанный к боту, иначе бот), `PORTFOLIO_DISCORD_URL` (иначе `DISCORD_INVITE`, иначе https://discord.gg/RuEzVfbWYt), `PORTFOLIO_X_URL`, `PORTFOLIO_INSTAGRAM_URL`, `PORTFOLIO_VK_URL` (по умолчанию https://vk.ru/quanty__family).

### Сайт: темы, «Обо мне», вход через Telegram, кросс-ссылки / Website

- Стиль Hub, тема авто/тёмная/светлая, RU/EN. Галерея с фильтром по темам (теги публичных артов, `?tag=`), раздел «Обо мне» (`/portfolio/about` или `#about`).
- Кнопки: «Открыть бота» (t.me/Quanty101bot), «Mini App» (`https://t.me/<бот>?startapp`, нужен Main Mini App в BotFather; `MINIAPP_URL` переопределяет), Discord (`PORTFOLIO_DISCORD_URL` / `DISCORD_INVITE`, по умолчанию https://discord.gg/RuEzVfbWYt), Telegram, X, Instagram, VK.
- `SITE_URL` — адрес сайта (например `https://quantyfamily.com`). Если это отдельный домен, `/` и `/about` на нём (и на его паре с `www.` / без `www.`) отдают сайт. Без него: `PUBLIC_URL/portfolio`.
- Вход: Telegram Login Widget → `POST /api/site/login`, хэш проверяется на сервере (HMAC-SHA256, ключ SHA256(токена бота), не старше `SITE_LOGIN_MAX_AGE_SEC`=86400). Сессия — HttpOnly Secure cookie `qsite`, подпись `SITE_SESSION_SECRET` (или ключ из токена), `SITE_SESSION_DAYS`=7. Для виджета в BotFather нужен `/setdomain` (домен сайта).
- Админ сайта — только `OWNER_TELEGRAM_ID` (6346641244): включать/убирать арты, править «Обо мне» RU/EN (`/api/site/admin/*`, заголовок `x-site-csrf: 1`). Остальные только смотрят.
- Бот: `/site` и кнопка «🌐 Сайт / Website» в /start. Mini App: кнопка сайта в шапке. Discord: `/site` и ссылка в приветствии.

### Сайт: главная и галерея / Home and gallery

- Разделы: главная (`/`), галерея (`/gallery`), «Обо мне» (`/about`); на Hub-хосте те же пути под `/portfolio/…`. Переходы без перезагрузки (`history.pushState`), старые `#about`/`#gallery` работают.
- Главная: большой арт Кванти (`public/kvanti-hero.webp`, JPEG-запасной), анимации (свечение, искры, плавание; при `prefers-reduced-motion` выключены), кнопки бота/Mini App/Discord, счётчики, полоса «Новые арты».
- Тема как в Mini App: Авто/Тёмная/Светлая (тот же ключ `quanty-theme`), сезонное оформление из `/api/season` (`public/season.js`).
- Галерея: фильтры «Сезон» и «Тема» с подписями RU/EN (`GET /api/portfolio?season=&tag=`, условия через И; ответ содержит `filters` и `labels` у артов), подгрузка при прокрутке (IntersectionObserver, кнопка «Показать ещё» как запасной вариант), `loading="lazy"`, скелетоны.
- Просмотр: на весь экран (Fullscreen API, клавиша F), стрелки ← →, свайпы (вниз — закрыть), счётчик, теги, ссылка на пост, предзагрузка соседних артов.

### Сайт: «Обо мне» и соцсети / About and socials

- «Обо мне»: досье Кванти (канон внешности, RU/EN, `DOSSIER` в `src/site.ts`, отдаётся в `GET /api/site` → `dossier`): взрослый стройный антро-лис, 170 см, мех в основном белый, чёрные волосы с чёлкой, фиолетовые глаза, чёрный хвост с белым кончиком, чёрное расстёгнутое худи, белая футболка, фиолетовый кристалл-кулон. Ниже текст владельца (правится в админке) и блок «Где меня найти».
- Соцсети — фирменные кнопки (на главной, в «Обо мне», в подвале): Telegram-канал, Discord, VK «Quanty family», Instagram @quanty_101_ion, X. Ссылки только из `portfolioLinks()` (env `PORTFOLIO_*_URL` или прежние значения по умолчанию).

### Сайт: личный кабинет / Personal cabinet

- Раздел «Кабинет» (`/cabinet`): вход через Telegram (тот же виджет и cookie `qsite`). Для любого вошедшего: уровень, XP, прогресс до следующего уровня, XP за неделю, серия дней и достижения из бота (профиль `tg:<id>`, `src/community.ts`), избранные арты.
- `GET /api/site/me` (нужна сессия) → `{ me, profile, favoriteIds, favorites, favoriteCount }`; `POST /api/site/favorite` `{ id, on }` (сессия + `x-site-csrf: 1`). Избранное общее с Mini App (`gallery_favorites`). С сайта можно отметить только публичный арт; скрытые, 18+ и не попавшие на сайт арты в кабинете не показываются.
- В галерее у вошедшего на артах есть ♡, в просмотре есть кнопка «В избранное». Модуль `src/site-cabinet.ts`.

### Сайт: SEO, скорость, новости / SEO, speed, news

- **Превью и SEO** (`src/site-seo.ts`): сервер подставляет в `<head>` страницы (между `<!--seo-->…<!--/seo-->`) title, description, canonical (от `SITE_URL`), Open Graph (`og:image` = `public/og-image.jpg` 1200×630, абсолютный URL), Twitter card, JSON-LD (WebSite + Person со ссылками соцсетей). Свои тексты у главной, галереи, «Обо мне», кабинета (`noindex`); `?lang=en` даёт английские. Ссылка на арт `/gallery?art=<id>` (кнопка «Поделиться» в просмотре) получает название и картинку арта, но только у публичного арта. На домене сайта есть `/robots.txt` и `/sitemap.xml` (страницы и публичные арты, hreflang ru/en). Telegram и VK кэшируют превью: после смены обнови его через @WebpageBot (Telegram) и заново вставь ссылку в VK.
- **Скорость**: картинки портфолио отдаются в WebP, если браузер их принимает (`sharp`; превью до 720 px q78, полные до 2560 px q86, только если WebP меньше оригинала), лежат в памяти (`SITE_IMAGE_CACHE_MB`, по умолчанию 64), приходят с ETag/304 и `Cache-Control: max-age=604800` (`src/site-images.ts`). Статика: ETag/304, br/gzip для текста; ресурсы страницы с `?v=<хэш>` кэшируются на год (`immutable`). Арт главной в WebP (`preload`).
- **Новости канала** (`src/site-news.ts`): посты привязанного канала из обновлений `channel_post`/`edited_channel_post`, которые бот уже получает (текст или подпись до 700 символов, дата, ссылка). Bot API не отдаёт историю, поэтому список начнётся с первого поста после деплоя. Посты с 18+ хэштегами на сайт не попадают, хранятся последние 100. `GET /api/site/news` отдаёт 6 последних, на главной блок «Новости канала». В админке сайта любой пост можно скрыть (`GET/POST /api/site/admin/news` `{ id: "chat:message", hidden }`).

## Публикация артов

`POST /api/publish-art` публикует картинку без подписи: сначала в Telegram-канал, затем тот же файл в Discord-канал из `/setchannel`. Дедуп 24 часа, лимит 30 публикаций в час, ответ `{ ok, id, telegram, discord }`. Авторизация: `Authorization: Bearer` с `ADMIN_TOKEN` или `PUBLISH_KEY`.

Строка публикации пишется до `sendPhoto` (статус `publishing`). Повтор того же файла, пока строка жива, фото не шлёт. После успеха статус `published`. Явная ошибка Telegram строку снимает, сетевая ошибка (фото могло уже уйти) — нет, чтобы ретрай не задвоил пост.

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

С `X_ART_AUTOPOST=1` и ключами `X_API_*` тот же арт уходит и в X (после Telegram и Discord, `POST /2/media/upload` + `POST /2/tweets`), ссылка на пост сохраняется в `x_url`. VK и Instagram сервис не трогает. Посты других ботов в канале (например, рекламного) сервис не редактирует и не удаляет: он работает только со своими сообщениями.

Просмотры и реакции Telegram берутся из обновлений `channel_post` и `message_reaction_count`: Bot API не отдаёт историю просмотров. У обычных сообщений Discord просмотров нет.

## Модерация и характер бота

### Сайт: английская версия / English version

- Все тексты сайта лежат в одном файле `public/site-i18n.js` (`window.QI18N = { ru, en }`). Его загружает браузер, а сервер читает тот же файл (`src/site-i18n.ts`, в пустой песочнице `vm`). Новый текст добавляй сразу на двух языках: тест `test/site-english.test.ts` проверяет, что у каждого ключа есть RU и EN и что в EN нет кириллицы.
- `?lang=en` сервер отдаёт уже на английском (`<html lang="en">`, тексты `data-t`, title и описание). Превью, поисковики и браузеры без JS видят английский.
- У каждой страницы (кроме кабинета) в `<head>` есть `hreflang` ru/en/x-default. Переключатель RU/EN меняет язык без перезагрузки и обновляет адрес: в EN добавляет `?lang=en`, в RU убирает его, так что скопированная ссылка откроется на том же языке. Ссылки меню сохраняют язык, заголовок вкладки свой у каждого раздела.
- Язык по умолчанию: `?lang`, иначе последний выбранный (localStorage), иначе язык браузера. Сервер без `?lang` всегда отдаёт RU, чтобы у одного адреса был один язык для поисковиков.

### Антиспам / Antispam (CHAT_ANTISPAM=1)

- Флуд: одно и то же сообщение `SPAM_REPEAT` (3) раза за `SPAM_REPEAT_SECONDS` (120) → удаление + мут `mute1_min`; уведомление с причиной и текстом, в админ-чат с кнопкой «Снять мут».
- Массовые упоминания: `SPAM_MENTIONS` (5)+ @ в одном сообщении → удаление + предупреждение.
- Имя: новичок с матом/18+ в имени или @нике → бан на `ban_days` (в чате пишется ID, а не имя; причина и слово — да).
- `/badword add фраза из слов` — фразы целиком (порядок слов, без учёта знаков и пробелов).
- Подписи к фото и видео проверяются так же, как текст.

### Модерация 2.0 / Moderation 2.0

- `/mod` (ЛС владельца) — настройки: `ban_days` (бан за мат/18+, по умолч. 14), `mute1_min` (10), `mute2_min` (60), `strike_hours` (24), `notice_seconds` (60). `/mod set ключ значение`, `/mod set ключ default`. Хранятся в `kv` (`mod.*`), важнее env.
- `/modlog [N]` — журнал модерации (таблица `mod_log`: баны, муты, предупреждения, разбаны, кики; причина и слово). Слово в журнале и в уведомлениях есть, в логах сервера нет.
- Под каждым автобаном/мутом в админ-чате кнопка «🕊 Разбанить / Unban» (`mu:b:ID`) или «🔊 Снять мут» (`mu:m:ID`): владелец или любой в админ-чате.
- Mini App, карточка «Фильтры, настройки и журнал»: редактор стоп-слов и своего строгого списка, настройки, журнал и итоги за 7 дней. API (только владелец по initData): `GET /api/admin/words`, `POST /api/admin/words {list: stop|bad, op: add|remove, word}`, `GET`/`POST /api/admin/modsettings {key, value}`, `GET /api/admin/modlog`.
- Недельная сводка владельцу получила блок «🛡 Модерация»: счётчики по действиям, TG/DC и частые слова.


Владелец определяется только по числовому Telegram ID: `OWNER_TELEGRAM_ID` (или `OWNER_TG_ID`), по умолчанию `6346641244`. `OWNER_TG_USERNAME`, `OWNER_DISCORD_ID`, `OWNER_VK_ID` помогают узнавать владельца и защищают его от бана, но прав сами по себе не дают: ник без совпадения ID ничего не открывает.

Команды владельца (в личке, в группе и в обсуждении канала). Цель: ответ на сообщение, упоминание, числовой ID или `@username`, которого бот уже видел:

| Команда | Пример |
|---|---|
| `/ban` | ответом `/ban 1d спам`, `/ban 123456789`, `/ban @nick реклама` |
| `/unban` | `/unban 123456789` |
| `/mute` | ответом `/mute 30m флуд`, `/mute @nick 2h` |
| `/unmute` | `/unmute @nick` |
| `/kick` | ответом `/kick` (выкинуть из группы, вернуться можно) |
| `/bans` | список банов и мутов со сроками (Екб) |
| `/whois` | ответом `/whois` или `/whois @nick`: ID, ник, статус |
| `/id` | любой пользователь видит свой ID |

Сроки: `m/м`, `h/ч`, `d/д`, `w/н` (без срока = навсегда). Баны и муты хранятся в SQLite (`tg_sanctions`, `tg_users` в `$DATA_DIR/quanty.db`) и переживают перезапуск. Забаненных и замученных бот игнорирует (команды, кнопки, реакции, голос в Mini App). Где бот админ (текущая группа, обсуждение канала, сам канал для бана), он вызывает `banChatMember` / `restrictChatMember`. Никогда не цель: владелец, сам бот, любые боты (в т.ч. рекламный бот канала), служебные аккаунты Telegram, `AD_BOT_USERNAME`, `AD_BOT_ID`, `PROTECTED_TG_IDS`, `PROTECTED_TG_USERNAMES`. Посты канала бот не трогает.

Характер: `src/persona.ts`, шаблоны без LLM. Хитрый лис Кванти, приветствие по времени суток (Екатеринбург), обращение по имени, «хозяин/создатель» для владельца, сезонные нотки (1.12–15.01 новогодние). В личке бот отвечает на обычный текст (привет, спасибо, как дела, спокойной ночи и т. п.).

## ПК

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

Последняя команда только готовит `./data/restore/quanty.db` и печатает дальнейшие шаги. Файл `./data/quanty.db` она не меняет; подмену делает старт с `RESTORE_ON_BOOT=1`.

## Доступ

Голосовать и смотреть итоги могут все. Статус ПК, задачи и управление голосованием — только владелец: в боте по `OWNER_TELEGRAM_ID`, в Mini App по проверенному `initData`, на веб-дашборде после ввода `ADMIN_TOKEN`.

## Статистика каналов (владелец)

Карточка «Статистика каналов» — вверху вкладки «Админ» в Mini App (только владелец) и на дашборде;
API: `GET /api/admin/stats-overview?days=30&refresh=1` (владелец Mini App или `ADMIN_TOKEN`).

Только реальные данные. Если источник не подключён или API не отдаёт цифру — «нет данных» и причина.

| Канал | Что показывается | Откуда |
|---|---|---|
| Telegram-канал | подписчики, посты, просмотры, реакции за период | `getChatMemberCount` + `published_arts` (просмотры/реакции присылает Telegram) |
| Бот и Mini App | подписчики уведомлений, профили, лайки, реакции, комментарии | база Hub |
| Discord | участники, посты, реакции | Discord-бот + база |
| X | читатели, посты, лайки | `GET /2/users/me` (ключи `X_API_*`) |
| VK «Quanty family» | участники | `groups.getById` (`VK_GROUP_TOKEN`, `VK_GROUP_ID`) |
| Instagram | читатели, публикации | `graph.instagram.com/me` (`INSTAGRAM_ACCESS_TOKEN`) |

Каждые 6 часов сохраняется снимок (`stats_snapshots`) — из них считается прирост за 7 и 30 дней.
Охват VK/Instagram (просмотры) требует прав администратора приложения — пока «нет данных».

## Арты в X (@Quanty_101_ion) с картинкой

- `POST /api/publish-art` (ADMIN_TOKEN или PUBLISH_KEY): поля/параметры `x` (`1` — опубликовать в X сразу, `0` — не публиковать; без поля решает `X_ART_AUTOPOST`) и `caption` (подпись в X, до 280 символов; пост в Telegram остаётся без подписи). При `x`/`caption` в ответе есть поле `x` (`posted` + `url` / `skipped` / `failed`).
- `POST /api/admin/arts/<id>/x` (ADMIN_TOKEN) `{"confirm": true, "caption": "…", "force": false}` — публикует уже сохранённый арт (картинка из галереи) и сохраняет `x_url`. Уже есть `x_url` → 409, пока не передан `force: true`.
- `GET /api/health` → `x: true|false` (готовы ли ключи; сами ключи не показываются). `GET /api/admin/x` → режим (`oauth1` / `oauth2`) и автопостинг.
- Ключи: OAuth 1.0a (`X_API_KEY`, `X_API_SECRET`, `X_ACCESS_TOKEN`, `X_ACCESS_TOKEN_SECRET` или `X_ACCESS_SECRET`; приложение с правами Read and write) — или для новых приложений OAuth 2.0: `X_CLIENT_ID` (+ `X_CLIENT_SECRET`), затем `GET /api/admin/x/oauth2/start` и согласие в x.com (scopes `tweet.read tweet.write users.read media.write offline.access`; токены хранятся в SQLite и обновляются сами).
- Загрузка: `POST /2/media/upload` (base64, `media_category: tweet_image`, JPEG/PNG/WEBP до 5 МБ), затем `POST /2/tweets` с `media.media_ids`.

## Админка в Mini App: модерация и сводка

Вкладка «Управление» → карточка «Модерация / Moderation» (`public/admin-mod.js`, `src/admin-mod.ts`). Видна только владельцу.

- `GET /api/admin/summary` — счётчики: очередь (на одобрении, по календарю, с ошибкой, отложенные посты), арты, подписчики, ошибки публикации за сутки, число банов. Сама очередь по-прежнему в карточке «Очередь публикаций».
- `GET /api/admin/mod` — активные баны и последние 20 действий (`admin_audit`).
- `POST /api/admin/mod/ban` `{ userId, reason?, hours? }` и `POST /api/admin/mod/unban` `{ userId }`. Только числовой Telegram ID, без username. Владелец, сам бот, служебные и защищённые аккаунты (`PROTECTED_TG_IDS`) не банятся.
- Доступ: подписанный initData Mini App с числовым id владельца (`OWNER_TELEGRAM_ID`). `ADMIN_TOKEN`, имя и username эти маршруты не открывают (403). Бан действует сразу в боте, голосовании и XP (та же таблица, что у `/ban`).
- Новых переменных нет.

## Кропы артов для VK и Instagram (4:5 и 1:1)

`src/crops.ts`, карточка «Кропы 4:5 и 1:1 / Crops» во вкладке «Управление» (`public/crops-admin.js`). Автопостинга в VK и Instagram нет: файлы можно скачать или получить в боте.

- Размеры: 4:5 = 1080×1350, 1:1 = 1080×1080, JPEG. Источник — копия арта в Telegram (до 1280 px по длинной стороне), поэтому меньше 1080 px растягивается. Берутся только опубликованные арты галереи, не скрытые.
- Режим `smart` (по умолчанию): если владелец отметил фокус (точка или рамка вокруг головы и хвоста), окно кадра включает рамку целиком, если она влезает, иначе центрируется на ней. Без фокуса кадр выбирает эвристика `sharp` (`attention`): хвост она может не поймать. Режим `fit`: арт целиком на размытом тёмном фоне, ничего не обрезается.
- API (владелец по initData или `ADMIN_TOKEN`): `GET /api/admin/arts/:id/crops` (план окон), `GET /api/admin/arts/:id/crop?ratio=4x5|1x1&mode=smart|fit` (файл), `POST /api/admin/arts/:id/focus` `{x,y}` или `{x0,y0,x1,y1}` (0..1), `DELETE …/focus`, `POST /api/admin/arts/:id/crops/send` `{mode}` (оба файла владельцу документами).
- Бот: `/crop номер [fit]` у владельца присылает 4:5 и 1:1 документами.
- `ART_CROPS_AUTO=1` — после каждой публикации присылать оба кропа владельцу автоматически. По умолчанию выключено.
- Зависимость: `sharp` (в `package.json`). Без неё API отвечает 503, остальное Hub работает.

## Галерея: теги по группам, поиск, избранное

Mini App → «Галерея»: строка поиска, переключатель групп «Вид / Сезон / Тема», фильтр «Избранное», кнопка-искра в просмотрщике арта. Владелец в просмотрщике видит кнопку `#` и задаёт теги арта (вид, сезон, тема). Контракт API: `docs/gallery-api.md`, раздел «Группы тегов, поиск, избранное». Новых переменных нет. Старые арты без тегов в группы не попадают, пока владелец не проставит теги.

## Сезонное оформление Mini App и строк бота

`src/season-theme.ts`, `public/season.js`, карточка «Сезонное оформление / Seasonal theme» во вкладке «Управление». Стиль 8-bit Hub сохранён: падающие пиксели (снег, лепестки, листья, искры, сердечки), на Новый год ещё гирлянда сверху и плашка с названием в шапке. При `prefers-reduced-motion` анимации нет. Названия RU/EN по языку Mini App; строки бота — русская, затем английская.

- Календарь (Екатеринбург, включительно): Валентин 8–15 февраля, Хэллоуин 24 октября – 2 ноября, Новый год 1 декабря – 15 января (та же граница, что в `poll-seasons.ts`), зима 16 января – февраль, весна март–май, лето июнь–август, осень сентябрь–ноябрь. Праздник важнее сезона.
- `SEASON_THEME` — начальный режим: `off` (по умолчанию, ничего не меняется), `auto` (`1`/`true`/`on` тоже) или ключ темы (`winter`, `newyear`, `spring`, `summer`, `autumn`, `halloween`, `valentine`). Владелец меняет режим в админке (`POST /api/admin/season` `{ mode }`), сохранённый режим сильнее переменной.
- `GET /api/season` — публичный, отдаёт только `{ theme, name: { ru, en } }` (`theme: null` — выключено). `GET /api/admin/season` — режим, что показано, что по календарю, ближайшая смена.

## Недельная сводка владельцу / Weekly owner digest

RU: В воскресенье 20:00 (Екб) владельцу в личку приходит сводка: рост подписчиков TG и Discord за 7 дней, топ-3 арта недели по реакциям (TG + Discord + Mini App), итоги опроса. Нет данных — так и пишем. `OWNER_DIGEST=1` включает планировщик (по умолчанию выключен), `OWNER_DIGEST_AT` (по умолчанию `sun 20:00`). Неделя отправляется один раз (kv `digest.last`), пропущенный слот досылается в течение 12 ч. Команда владельца `/digest` — сводка прямо сейчас, работает и при выключенном флаге.

EN: Sundays 20:00 Ekb the owner gets a DM: TG and Discord growth over 7 days, top-3 arts of the week by reactions (TG + Discord + Mini App), poll results; "no data" where there is none. `OWNER_DIGEST=1` enables the scheduler (off by default), `OWNER_DIGEST_AT` defaults to `sun 20:00`. One send per week; a missed slot is sent within 12 h. Owner command `/digest` sends it now, flag or not.

## Чаты сообщества: общий чат и админский чат / Community chats

RU: `src/community-chats.ts`. **Общий чат** (чат обсуждения канала, либо `GENERAL_CHAT_ID`): `COMMUNITY_GROUP_SETUP=1` при старте выставляет права участников (текст, медиа, стикеры, опросы, ссылки; менять инфу, закреплять и приглашать нельзя, это админам) и пишет в лог, что изменилось; `/groupsetup` у владельца в личке делает то же сразу. `CHAT_GUARD=1`: двуязычное приветствие (RU, затем EN) с правилами и защита от новичков: ссылки, пересылки из каналов и флуд от людей, вошедших менее `CHAT_NEWCOMER_HOURS` (24) часов назад, удаляются молча (предупреждение пишет другой бот). Бан по ID в админке Mini App теперь ещё и банит в общем чате. Slow mode не включается. **Админский чат**: владелец пишет `/adminchat` внутри группы (или `ADMIN_CHAT_ID`). Когда владелец (по числовому ID) выдаёт кому-то права админа в канале или общем чате, этот человек получает в личку одноразовую ссылку в админский чат (1 вход, 24 часа); если бот не может написать, ссылка уходит владельцу с пометкой, кому переслать. Права сняли: бот убирает человека из админского чата (ban + unban), если он не админ в другом месте. Владельца и бота не трогает, ссылки не пишет в лог. `ADMIN_CHAT_MIRROR=1` (по умолчанию выкл) дублирует алерты и сводку в админский чат. Нужен `chat_member` в `allowed_updates` (добавлен). Команды владельца: `/adminchat`, `/groupsetup`, `/chats`.

EN: General chat (the channel's discussion group, or `GENERAL_CHAT_ID`): `COMMUNITY_GROUP_SETUP=1` sets member permissions on boot (text, media, stickers, polls, links; no change info/pin/invite) and logs the diff; `/groupsetup` (owner DM) does it now. `CHAT_GUARD=1`: RU+EN welcome with rules and a newcomer guard (links, channel forwards, floods from people who joined under `CHAT_NEWCOMER_HOURS` = 24 h ago are deleted silently). Mini App ban by ID also bans in the general chat. No slow mode. Admins chat: the owner sends `/adminchat` inside the group (or `ADMIN_CHAT_ID`). When the owner promotes someone to admin in the channel or general chat, that person gets a one-time invite (1 use, 24 h) by DM, or the owner gets it to forward if the bot cannot write. Demoted people are kicked from the admins chat (ban + unban) unless admins elsewhere. Owner and bot are never touched; links are never logged. `ADMIN_CHAT_MIRROR=1` (default off) copies alerts and the digest into the admins chat.

## Два чата сообщества, архив артов, заказы в кабинете

- **Русский и английский чаты.** Вопрос дня (`DAILY_QUESTION=1`) уходит в оба чата: в русском общем чате русский текст первым, в английском (`ENGLISH_CHAT_ID`, по умолчанию `-1005967983499`) английский первым. Если один чат не принял сообщение, вопрос всё равно считается опубликованным, ошибка видна в ответе `/question`. С `CHAT_ACTIVITY=1` активность английского чата считается отдельно (свой `chat_id`), `/chattop` в нём показывает топ этого чата английским первым, недельный топ публикуется в каждом чате отдельно (kv `act.last` и `act.last.en`). С `CHAT_XP=1` XP начисляется за сообщения в обоих чатах по той же причине `tg_chat_message` (2 XP, кулдаун 1 мин, до 30 начислений в день). Кулдаун и дневной лимит общие на человека: два чата не дают двойной лимит. Модерация (плохие слова, стоп-слова, антиспам, проверка ссылок при рейде) и `/chatrank` работают только в русском чате. `/chattop` владельца в личке показывает оба чата.
- **Сводка и статистика.** В панели статистики и в недельной сводке (`/digest`, она же уходит в админ-чат при `ADMIN_CHAT_MIRROR=1`) два отдельных блока: «Русский чат» и «Английский чат» — участники (`getChatMemberCount`, рост по снимкам `chat_ru.members` / `chat_en.members`), сообщения и активные люди за период по счётчику `CHAT_ACTIVITY`.
- **Предложки.** `/suggest` помечает в админ-чате, из какого чата человек: по активности в чатах, иначе по членству (`getChatMember`). Если неизвестно, подпись прежняя. Одобренное по-прежнему не публикуется само.
- **Кнопки чатов.** На сайте (главная) и в Mini App (профиль) две кнопки: русский чат и английский чат. Ссылки сайта можно переопределить `PORTFOLIO_CHAT_RU_URL` / `PORTFOLIO_CHAT_EN_URL`.
- **Заказы.** В кабинете сайта и в профиле Mini App видны свои заказы арта (только просмотр, заказ оформляется в Mini App).
- **Архив артов на томе** (`ART_ARCHIVE`, по умолчанию включён, `0` выключает): после каждой публикации в `$DATA_DIR/arts-archive/<id>/` пишутся `original.<ext>` (файл как загружен), `watermarked.<ext>` (водяной знак Кванти справа внизу, подпись Quanty_101_ion) и `crop-4x5.jpg` (1080×1350 с водяным знаком; при смене фокуса кроп пересобирается). Водяной знак ставит настоящий скрипт `assets/watermark/watermark.py` (Python 3 + Pillow ставятся в Docker-образ, сборка падает, если Pillow не импортируется) с теми же настройками: 12% короткой стороны, 45% непрозрачности, отступ 2,5%, тень, подпись Quanty_101_ion справа внизу; картинка знака — `assets/watermark/kvanti_watermark.png`. Путь к Python можно задать `WATERMARK_PYTHON` (по умолчанию `python3`). Если Python или Pillow нет, архив пропускается с предупреждением в логе, публикация не ломается. В архив попадают только новые публикации: старые арты из Telegram не дозаполняются, потому что Telegram пережимает копию.
- **Бэкап архива.** Бэкап артов в бакет теперь копирует и архив: `arts/archive-original/<id>.<ext>`, `arts/archive-watermarked/<id>.<ext>`, `arts/archive-4x5/<id>.jpg`. Пересобранный файл загружается заново под тем же ключом. Существующие объекты не удаляются. `POST /api/admin/art-backup` старые арты в архив не дозаполняет, `GET` показывает поле `archive`.
