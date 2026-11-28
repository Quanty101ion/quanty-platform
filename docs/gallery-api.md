# Галерея артов

Код: `src/gallery.ts`. Контракт согласован с Mini App (`feat/gallery-ui`).

Авторизация там, где она нужна, — заголовок `X-Telegram-Init-Data` (та же проверка, что у голосования: HMAC, если есть токен бота, иначе Ed25519). Невалидный или просроченный initData для чтения равен анониму. Для лайка и шаринга без валидного initData ответ `401` `{ "error": "Только из Telegram Mini App" }`.

Ошибки везде: `{ "error": "..." }`.

## Откуда берутся арты

Успешный `POST /api/publish-art` пишет строку в `published_arts` и копию в `gallery_arts`: `file_id` фото из Telegram, URL поста, sha256 файла, время, теги и `x_url`, если их передали.

Необязательные поля публикации (JSON-тело, multipart-поля или query):

| Поле | Формат |
|---|---|
| `tags` | массив строк, строка через запятую или `#тег`. До 8 штук, каждый 1–32 символа (буквы, цифры, `_`, `-`). Регистр сбрасывается |
| `x_url` / `xUrl` | `https://…`, до 500 символов |
| `author` | `tg:<id>`, `dc:<id>` или числовой Telegram id. Если не передан, автор — `tg:$OWNER_TELEGRAM_ID` (для антифарма лайков). В ответах галереи автор не отдаётся |

В ответ публикации добавлен `galleryId` — id арта в галерее.

## Объект арта

```json
{
  "id": 12,
  "fileId": "AgACAgQAAxkBAAI...",
  "url": "https://t.me/c/4428564359/120",
  "sha": "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
  "createdAt": "2026-11-28T15:04:00.000Z",
  "tags": ["winter", "night"],
  "xUrl": "https://x.com/quanty/status/1",
  "likes": 3,
  "liked": false
}
```

- `fileId` — file_id Telegram. Пустая строка у артов, которые попали в галерею только миграцией старых `published_arts` (у них не сохранился file_id).
- `url` — ссылка на пост в канале.
- `sha` — sha256 байтов картинки.
- `createdAt` — UTC ISO, момент публикации.
- `xUrl` — `null`, если ссылки на пост в X нет.
- `liked` — лайк текущего пользователя. Без валидного initData всегда `false`.

## GET /api/gallery?page=&sort=new|top&tag=

Список. Чтение публичное.

| Query | По умолчанию | |
|---|---|---|
| `page` | `1` | целое ≥ 1 |
| `sort` | `new` | `new` — сначала свежие; `top` — сначала по числу лайков, при равенстве свежее |
| `tag` | нет | один тег, точное совпадение после нормализации |

Размер страницы фиксирован: 20.

`200`

```json
{
  "arts": [],
  "page": 1,
  "pageSize": 20,
  "pages": 0,
  "total": 0,
  "sort": "new",
  "tag": null
}
```

`tag` в ответе — `null`, если фильтр не задан, иначе нормализованный тег. `pages` — `0`, если артов нет.

`400` — неизвестный `sort`, плохая страница или некорректный тег (в том числе больше одного).

```bash
curl -s 'https://HOST/api/gallery?page=1&sort=top&tag=winter' \
  -H 'X-Telegram-Init-Data: …'
```

## GET /api/gallery/tags

Все теги, которые есть хотя бы у одного арта.

`200`

```json
{ "tags": [ { "tag": "winter", "count": 4 }, { "tag": "neon", "count": 1 } ] }
```

Сортировка: по `count` убыванию, затем по имени.

## GET /api/gallery/art-of-day

Один арт на календарные сутки **Asia/Yekaterinburg (UTC+5, без DST)**. Выбор детерминированный (sha256 даты по отсортированным id) и **записывается на эти сутки**: новые арты, опубликованные позже в тот же день, выбор не меняют. Если сохранённый арт исчез, выбор считается заново.

`200`

```json
{
  "date": "2026-11-28",
  "tz": "Asia/Yekaterinburg",
  "art": { "id": 12, "fileId": "…", "url": "…", "sha": "…", "createdAt": "…", "tags": [], "xUrl": null, "likes": 0, "liked": false }
}
```

`404` `{ "error": "В галерее пока нет артов" }`, если галерея пустая.

Пост этого арта в канал выключен, пока `GALLERY_ART_OF_DAY_POST` не равен `1`, `true` или `yes`. Когда флаг включён, первый запрос за эти сутки (при привязанном канале и непустом `fileId`) один раз шлёт фото в канал. Повторного поста в те же сутки нет. Ошибка Telegram не ломает ответ эндпоинта.

## GET /api/gallery/:id

`200` — объект арта. `404` `{ "error": "Арт не найден" }`.

## POST /api/gallery/:id/like

Поставить лайк. Один лайк на пользователя: повторный POST не увеличивает счётчик.

`200`

```json
{ "liked": true, "likes": 4 }
```

`401` без initData, `404` если арта нет.

## DELETE /api/gallery/:id/like

Снять лайк. Повторный DELETE остаётся `{ "liked": false, "likes": N }`.

`200` — тот же объект `{ "liked", "likes" }`. `401` / `404` как у POST.

```bash
curl -s -X POST "https://HOST/api/gallery/12/like" -H 'X-Telegram-Init-Data: …'
curl -s -X DELETE "https://HOST/api/gallery/12/like" -H 'X-Telegram-Init-Data: …'
```

## POST /api/gallery/:id/share

Готовит сообщение для `Telegram.WebApp.shareMessage`. Бот вызывает `savePreparedInlineMessage`: фото по `file_id` арта (`InlineQueryResultCachedPhoto`), `user_id` из initData. Разрешены личные чаты, чаты с ботами, группы и каналы (`allow_user_chats`, `allow_bot_chats`, `allow_group_chats`, `allow_channel_chats`).

`200`

```json
{ "preparedMessageId": "abc123" }
```

`401` без initData, `404` если арта нет, `409` если у арта нет `file_id`, `503` без `TELEGRAM_BOT_TOKEN`, `502` если Bot API не вернул id.

```bash
curl -s -X POST "https://HOST/api/gallery/12/share" -H 'X-Telegram-Init-Data: …'
```

## XP за лайк

Только новый лайк (не повтор и не снятие) вызывает `awardXp` из `src/community.ts` через тонкую обёртку `src/xp-hook.ts`. `community.ts` эта ветка не меняет.

```ts
awardXp(`tg:${userId}`, 'like', {
  eventKey: `like:${artId}:${userId}`,
  targetUserId: authorKey, // автор арта, антифарм: свой арт не даёт XP
  name,
});
```

- `reason` — `like`. Правило регистрирует `xp-hook` (1 XP, до 20 в сутки, кулдаун 5 с), только если в `XP_RULES` его ещё нет.
- `eventKey` стабильный: снять лайк и поставить снова не фармит XP (`blocked: 'duplicate'`).
- `targetUserId` — автор. Лайк своего арта сохраняется в галерее, но XP не начисляется (`blocked: 'self'`).
- Снятие лайка XP не отзывает. Сбой XP не отменяет лайк.

## Миграция SQLite

При старте, если таблиц ещё нет (`CREATE TABLE IF NOT EXISTS`, данные не стираются):

- `gallery_arts` — id, `published_id` (уникальная связь с `published_arts`), `file_id`, `url`, `sha`, `created_at`, `tags` (JSON-массив), `x_url`, `author_key`
- `gallery_likes` — `(art_id, user_id)` первичный ключ

Уже опубликованные строки `published_arts` один раз копируются в галерею (`INSERT … WHERE NOT EXISTS`). `published_arts`, голоса, задачи и остальное не изменяются и не удаляются. У скопированных старых артов `file_id` пустой: шаринг и пост «арт дня» для них недоступны, пока арт не публиковался уже с галереей.

Выбор арта дня лежит в `kv`: `gallery.aotd.YYYY-MM-DD`.

## Проверка

```bash
npm test
```

Смотреть `test/gallery.test.ts`: список и пагинация, `sort=top`, фильтр тега, лайки (один на пользователя, снятие, XP и антифарм), арт дня на границе суток Екатеринбурга, шаринг, миграция без потери `published_arts`.
