# Галерея артов

Код: `src/gallery.ts`. Контракт для Mini App (фронт подстраивается под этот документ).

Чтение списка, карточки, арта дня, тегов и картинок публичное. `X-Telegram-Init-Data` проверяется только там, где нужен пользователь: список, карточка и арт дня — если заголовок передан, чтобы заполнить `liked`; лайк и шаринг — всегда, иначе `401`. Картинки (`/image`, `/thumb`) заголовок не смотрят.

Ошибки: `{ "error": "..." }`.

## Откуда берётся арт

Успешный `POST /api/publish-art` пишет строку в `published_arts` и карточку в `gallery_arts`: file_id (крупный размер), thumb file_id (меньший, если Telegram его вернул), URL поста, sha256, время, теги и `x_url`.

Таблица `schema_migrations` и колонка `published_arts.x_url` принадлежат ветке публикаций. Галерея их не создаёт. Если колонка `x_url` или `file_id` на `published_arts` уже есть, копирование её подхватывает.

Старые строки без file_id остаются с `hasImage: false`. В сетку, теги и арт дня они не попадают, `POST .../share` отвечает `409`. `GET /api/gallery/:id` такую карточку всё ещё отдаёт.

## Объект арта

```json
{
  "id": 12,
  "title": null,
  "caption": null,
  "author": { "name": "Quanty" },
  "tags": ["winter"],
  "likes": 3,
  "liked": false,
  "createdAt": "2026-11-28T15:04:00.000Z",
  "postUrl": "https://t.me/c/4428564359/120",
  "xUrl": null,
  "hasImage": true,
  "image": "/api/gallery/12/image",
  "thumb": "/api/gallery/12/thumb"
}
```

`title` и `caption` — `null`, если пусто. `author.name` по умолчанию `"Quanty"`. `image` и `thumb` — относительные пути этого же сервера. Ссылку `api.telegram.org/file/bot<TOKEN>` клиент не получает.

## GET /api/gallery?page=&sort=new|top&tag=

`page` с 1, `sort` — `new` (по умолчанию) или `top`, `tag` — один тег. Страница 20. В выдаче только арты с картинкой и не скрытые.

`200`

```json
{
  "arts": [],
  "page": 1,
  "pageSize": 20,
  "pages": 0,
  "total": 0,
  "hasMore": false
}
```

`hasMore` — есть ли следующая страница.

```bash
curl -s 'https://HOST/api/gallery?page=1&sort=top&tag=winter'
```

## GET /api/gallery/tags

`{ "tags": [ { "tag": "winter", "count": 4 } ] }` — только по видимым артам.

## GET /api/gallery/art-of-day

Один видимый арт на календарные сутки Asia/Yekaterinburg (UTC+5). Выбор — sha256 даты по отсортированным id, без записи в базу и без поста в канал.

`200` `{ "date": "2026-11-28", "art": { ... } }`

`404`, если видимых артов нет.

Пост в канал делает отдельный планировщик, и только если `GALLERY_ART_OF_DAY_POST` равен `1`, `true` или `yes`. Флаг `pending` старше 10 минут считается зависшим и запрос повторяется. `GET` этот планировщик не запускает.

## GET /api/gallery/:id

Карточка, в том числе с `hasImage: false`. Скрытый арт — `404`.

## GET /api/gallery/:id/image и GET /api/gallery/:id/thumb

Тело — байты файла. Заголовки: `Content-Type` картинки и `Cache-Control: public, max-age=86400`. Файл забирается через Bot API `getFile` на сервере. `thumb` использует меньший file_id, а если его нет — тот же, что и `image`.

`404` если арта нет, он скрыт или без картинки. `503` без токена бота.

## POST и DELETE /api/gallery/:id/like

Нужен initData. Один лайк на пользователя. Ответ `{ "liked": true, "likes": 4 }`. Повторный POST счётчик не увеличивает. Снятие — `DELETE`, тот же объект.

Новый лайк зовёт уже существующие причины XP (новую причину `like` галерея не заводит):

```ts
awardXp(`tg:${userId}`, 'like_given', { eventKey: `like:${artId}:${userId}`, targetUserId: authorKey, name });
awardXp(authorKey, 'like_received', { eventKey: `like:${artId}:${userId}`, targetUserId: `tg:${userId}` });
```

Лайк своего арта в галерее остаётся, XP лайкнувшему не начисляется (`blocked: 'self'`). Снятие лайка XP не отзывает.

## POST /api/gallery/:id/share

initData обязателен. `savePreparedInlineMessage`: фото по file_id, `user_id` из initData, разрешены личные чаты, чаты с ботами, группы и каналы.

`200` `{ "preparedMessageId": "…" }`

`409` без картинки, `429` если больше 8 шарингов за 10 минут, `401` без initData.

## DELETE /api/gallery/:id

Скрытие админом: `Authorization: Bearer ADMIN_TOKEN` или initData владельца. Строка остаётся, из сетки, арта дня, картинок и шаринга пропадает. `{ "ok": true, "hidden": true }`. Иначе `403`.

## Миграция

`CREATE TABLE IF NOT EXISTS` и `ALTER TABLE ... ADD COLUMN`, только для `gallery_arts` / `gallery_likes`. Существующие строки не удаляются. Колонки, которые добавляет ветка публикаций, не создаются здесь.

## Env

`GALLERY_ART_OF_DAY_POST` — пусто значит не постить. `1` / `true` / `yes` включает планировщик поста арта дня.

## Проверка

`npm test` на Node 24. Тесты галереи не задают `TELEGRAM_BOT_TOKEN` и не ходят на `api.telegram.org`.
