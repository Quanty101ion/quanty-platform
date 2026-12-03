# Галерея артов

Код: `src/gallery.ts`. Контракт для Mini App (фронт подстраивается под этот документ).

Чтение списка, карточки, арта дня, тегов и картинок публичное. `X-Telegram-Init-Data` проверяется только там, где нужен пользователь: список, карточка и арт дня — если заголовок передан, чтобы заполнить `liked`; лайк и шаринг — всегда, иначе `401`. Картинки (`/image`, `/thumb`) заголовок не смотрят.

Ошибки: `{ "error": "..." }`.

## Откуда берётся арт

Каждая успешная публикация (`POST /api/publish-art`, одобрение из очереди и календарь — все через `publishPlainArt`) пишет строку в `published_arts` и карточку в `gallery_arts`: file_id (крупный размер), thumb file_id (меньший, если Telegram его вернул), URL поста, sha256, время, теги, автор. Ошибка записи в галерею публикацию не валит: пост в канале уже есть.

Ссылка на X хранится в одном месте — `published_arts.x_url` (миграция v1). Её пишут `x_url` у `POST /api/publish-art` и `POST /api/publish-art/:id/x-url`; галерея читает её через join. Формат как у `x-url`: `https://x.com/<имя>/status/<id>`.

`author` в `POST /api/publish-art` (кому идёт XP `like_received`) принимается только с `ADMIN_TOKEN`. С `PUBLISH_KEY` — `403`. Без `author` автор — владелец канала (`OWNER_TELEGRAM_ID`).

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
  "commentCount": 0,
  "reactions": [
    { "emoji": "🔥", "count": 0, "mine": false },
    { "emoji": "😍", "count": 0, "mine": false },
    { "emoji": "🤩", "count": 0, "mine": false },
    { "emoji": "👏", "count": 0, "mine": false },
    { "emoji": "✨", "count": 0, "mine": false }
  ],
  "createdAt": "2026-11-28T15:04:00.000Z",
  "postUrl": "https://t.me/c/4428564359/120",
  "xUrl": null,
  "hasImage": true,
  "image": "/api/gallery/12/image",
  "thumb": "/api/gallery/12/thumb"
}
```

`title` и `caption` — `null`, если пусто. `author.name` по умолчанию `"Quanty"`. `image` и `thumb` — относительные пути этого же сервера. Ссылку `api.telegram.org/file/bot<TOKEN>` клиент не получает.

`reactions` — фиксированный набор `🔥 😍 🤩 👏 ✨`, всегда в этом порядке. `count` — сколько пользователей поставили эту реакцию, `mine` — поставил ли текущий пользователь (без initData всегда `false`). `commentCount` — число комментариев. Текст комментария в JSON остаётся обычной строкой; Mini App выводит его через `textContent`, не через HTML.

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

Один видимый арт на календарные сутки Asia/Yekaterinburg (UTC+5). Первый запрос дня выбирает арт (sha256 даты по отсортированным id) и закрепляет его в `kv` (`gallery.aotd.pick.<дата>`, `INSERT OR IGNORE`). Это единственная запись из `GET`, идемпотентная. Новые арты в течение дня выбор не меняют. Если закреплённый арт скрыли или у него пропала картинка, выбирается другой видимый и закрепление переписывается — планировщик постит тот же id. Пост в канал `GET` не делает.

`200` `{ "date": "2026-11-28", "art": { ... } }`

## GET /api/gallery/week-top

Топ недели: до `GALLERY_WEEK_TOP_N` видимых артов (по умолчанию 5). Счёт — число разных людей, поставивших лайк в окне. Связанные Telegram и Discord — один человек (`resolveKey`, тот же общий бюллетень, что у опросов). Лайк пишется как `user_key` `tg:<id>`; строка `dc:<id>` того же человека на том же арте второй раз не считается.

Пока в текущей неделе (с прошлого слота до сейчас) есть лайки, отдаётся она, `posted: false`. Если новых лайков нет, отдаётся последняя опубликованная подборка (`posted: true`) — тот же состав, что ушёл в канал. Чтение пост не создаёт.

`200`

```json
{
  "week": "2026-11-29",
  "from": "2026-11-22T15:00:00.000Z",
  "to": "2026-11-29T15:00:00.000Z",
  "tz": "Asia/Yekaterinburg",
  "posted": true,
  "arts": []
}
```

У арта те же поля, что в списке, плюс `place` и `weekLikes` (лайки за окно, не общий счётчик `likes`).

```bash
curl -s 'https://HOST/api/gallery/week-top'
```

`404`, если видимых артов нет.

Пост в канал делает отдельный планировщик, и только если `GALLERY_ART_OF_DAY_POST` равен `1`, `true` или `yes`. Флаг `pending` старше 10 минут считается зависшим и запрос повторяется. `GET` этот планировщик не запускает.

## GET /api/gallery/:id

Карточка, в том числе с `hasImage: false`. Скрытый арт — `404`.

## GET /api/gallery/:id/image и GET /api/gallery/:id/thumb

Тело — байты файла. Заголовки: `Content-Type`, `Cache-Control: public, max-age=86400`, `X-Content-Type-Options: nosniff`. Файл забирается через Bot API `getFile` на сервере; `file_path` кэшируется по file_id на 30 минут. Скачивание без редиректов (`redirect: 'error'`), не больше 10 МБ (проверка `Content-Length` и обрыв потока), байты должны быть JPEG/PNG/WEBP — `Content-Type` берётся из сигнатуры (`sniffImage`), а не из имени файла. `thumb` использует меньший file_id, а если его нет — тот же, что и `image`.

Лимит на клиента: IP из `X-Real-IP` (общий хелпер `clientIp` из `src/net.ts`, как у общего лимитера `/api/*`; `X-Forwarded-For` не используется). Счётчики — общий `hit()` из `src/ratelimit.ts`: 120 запросов в минуту и 90 за 10 секунд, поэтому страница из 20 миниатюр и несколько прокруток проходят. Сверх — `429` с `Retry-After`. Эти два маршрута исключены из общего лимитера `/api/*` (его бурст 40 за 10 с срабатывал бы на одной странице миниатюр). Настройка: `GALLERY_IMAGE_PER_MIN`, `GALLERY_IMAGE_BURST`.

`404` если арта нет, он скрыт или без картинки. `502` если Telegram не отдал файл, он больше 10 МБ или не картинка. `503` без токена бота.

## POST и DELETE /api/gallery/:id/like

Нужен initData. Один лайк на пользователя. Ответ `{ "liked": true, "likes": 4 }`. Повторный POST счётчик не увеличивает. Снятие — `DELETE`, тот же объект.

Новый лайк зовёт уже существующие причины XP (новую причину `like` галерея не заводит):

```ts
awardXp(`tg:${userId}`, 'like_given', { eventKey: `like:${artId}:${userId}`, targetUserId: authorKey, name });
awardXp(authorKey, 'like_received', { eventKey: `like:${artId}:${userId}`, targetUserId: `tg:${userId}` });
```

Лайк своего арта в галерее остаётся, XP лайкнувшему не начисляется (`blocked: 'self'`). Снятие лайка XP не отзывает.

## GET и POST /api/gallery/:id/reactions

`GET` публичный. Если передан initData, в `mine` отмечены реакции этого пользователя.

`POST` `{ "emoji": "🔥" }` требует initData. Набор только из пяти эмодзи выше. У пользователя не больше одной реакции каждого типа: повторный POST ту же снимает. Ответ — тот же объект, что у `GET`.

Новая реакция (не снятие) начисляет уже существующую причину XP `art_reaction` с ключом `gallery-react:<artId>:<userId>:<emoji>`. Повтор после снятия XP не удваивает. Снятие XP не отзывает.

Чужой эмодзи — `400` `{ "error", "code": "bad_emoji" }`. Без initData — `401`. Скрытый арт — `404`. Слишком часто — `429` и `Retry-After` (`code: "rate"`). Считается общим `hit()` из `src/ratelimit.ts`: 20 за 10 секунд и 60 за минуту на пользователя. Владелец (`OWNER_TELEGRAM_ID`) не считается, как в общем HTTP-лимитере.

## GET /api/gallery/:id/comments?page=

Страница 20, новые сверху. Публично. С initData у своих комментариев `mine` и `canDelete` равны `true`. У владельца `canDelete: true` на любом комментарии, `mine` — только на своём.

`200`

```json
{
  "comments": [
    {
      "id": 4,
      "author": { "name": "Ada" },
      "text": "красиво",
      "createdAt": "2026-11-28T15:04:00.000Z",
      "mine": false,
      "canDelete": false
    }
  ],
  "page": 1,
  "pageSize": 20,
  "pages": 1,
  "total": 1,
  "hasMore": false
}
```

`id` пользователя в ответ не входит. Некорректная страница — `400`. Скрытый арт — `404`.

## POST /api/gallery/:id/comments

initData обязателен. Тело `{ "text": "..." }` (поле `body` тоже принимается). Текст обрезается по краям, из него убираются невидимые символы, перевод строки схлопывается. Длина 1…500 символов (кодовые точки). Не больше трёх ссылок `http://` / `https://`. Управляющие символы — `400`.

`200` `{ "comment": { ... }, "total": 2 }`.

Антиспам: тот же текст того же пользователя на этом арте в течение 10 минут — `429` `code: "duplicate"`; больше 40 комментариев пользователя на арт — `429` `code: "cap"`; общий `hit()` — 8 за 10 секунд и 20 за минуту, `429` `code: "rate"` и `Retry-After`. Владелец лимитер не тратит, дубликат и потолок 40 остаются.

## DELETE /api/gallery/:id/comments/:commentId

initData обязателен. Автор удаляет свой комментарий. Владелец (`OWNER_TELEGRAM_ID`, initData) удаляет любой. Чужой — `403`. Нет такого комментария у этого арта — `404`. Ответ `{ "ok": true, "total": 1 }`.

## POST /api/gallery/:id/share

initData обязателен. `savePreparedInlineMessage`: фото по file_id, `user_id` из initData, разрешены личные чаты, чаты с ботами, группы и каналы.

`200` `{ "preparedMessageId": "…" }`

`409` без картинки, `429` если больше 8 шарингов за 10 минут, `401` без initData.

## DELETE /api/gallery/:id

Скрытие админом: `Authorization: Bearer ADMIN_TOKEN` или initData владельца. Строка остаётся, из сетки, арта дня, картинок и шаринга пропадает. `{ "ok": true, "hidden": true }`. Иначе `403`.

## Миграция

`src/migrate.ts`, версия 3 `gallery_arts_and_likes` (после v1/v2 публикаций): `CREATE TABLE IF NOT EXISTS` для `gallery_arts` / `gallery_likes`, недостающие колонки через `ADD COLUMN`, индексы. Колонку `published_arts.x_url` не трогает (её добавляет v1). Если у старой `gallery_arts` была своя `x_url`, непустые значения переносятся в пустые `published_arts.x_url`. Строки не удаляются. После `migrate()` `publish.ts` копирует старые `published_arts` в галерею (идемпотентно). На импорте `gallery.ts` DDL не выполняет и планировщик не запускает — он стартует в `start()` сервера.

Реакции и комментарии — версия **20** `gallery_reactions_and_comments` (`gallery_reactions`, `gallery_comments`). Топ недели — версия **6** `gallery_week_tops`. Номера разные, обе миграции применяются.

## Топ недели

Раз в неделю, в `GALLERY_WEEK_TOP_AT` (по умолчанию воскресенье 20:00, Asia/Yekaterinburg), сервис считает окно прошедших 7 суток до слота и постит подборку в привязанный канал: альбом `sendMediaGroup`, одно фото — `sendPhoto` с кнопкой Mini App. Тот же `callApi`, что у арта дня. Запись недели — `gallery_week_tops` (миграция v6). Повтор того же `week_key` пост не шлёт. Если процесс поднялся уже после слота и недели в таблице нет, подборка уходит вскоре после старта. Пустая неделя пост не создаёт и помечается `empty`, чтобы не спрашивать снова. Обрыв сети после отправки помечает неделю `uncertain` и не повторяет её. Явный отказ Telegram (`ok: false`) — `failed`, повтор есть.

X — только если заданы все четыре `X_API_*`. Иначе в логе `X post skipped`, канал при этом публикуется. Секреты в лог не попадают.

Владелец в личке: `/weektop` — предпросмотр, `/weektop now` — опубликовать. Чужому id команда выглядит как неизвестная. Ранний `/weektop now` до слота публикует текущую неделю и закрывает её ключ, так что слот второй раз не постит.

## Остановка

Таймер арта дня снимается хуком `onShutdown` (имя `gallery`). Таймер топа недели — хук `weektop`: в начале дренажа по SIGTERM он снимается и заново не ставится. Лимитер и кэш `file_path` таймеров не имеют: записи вытесняются при обращении.

## Env

`GALLERY_ART_OF_DAY_POST` — пусто значит не постить. `1` / `true` / `yes` включает планировщик поста арта дня.

`GALLERY_WEEK_TOP_AT`, `GALLERY_WEEK_TOP_N`, `GALLERY_WEEK_TOP` — слот, размер топа и выключатель расписания. `X_API_KEY`, `X_API_SECRET`, `X_ACCESS_TOKEN`, `X_ACCESS_TOKEN_SECRET` — пост в X, все четыре или никакого.

## Проверка

`npm test` на Node 24. Тесты галереи не ходят на `api.telegram.org`: где нужен токен, он фейковый, а `fetch` подменён.


## Группы тегов, поиск, избранное

Код: `src/gallery-tags.ts`. Теги по-прежнему свободные строки (латиница, нижний регистр); группа определяется по словарю: `species` (вид: fox, wolf, hyena, lynx, raccoon, redpanda, tiger, snowleopard, hare, jackal, marten, …), `season` (winter, newyear, spring, summer, autumn, halloween, valentine), всё остальное — `theme`.

- `GET /api/gallery/tags` — к каждому тегу добавлены `group` и `label: { ru, en }` (для неизвестных тегов label равен самому тегу), сверху `groups: ["species","season","theme"]`.
- `GET /api/gallery?q=&group=&fav=1` — к `page`, `sort`, `tag` добавлены: `q` (поиск до 40 символов по тегам, названию, подписи и русским/английским названиям известных тегов: «лиса» найдёт `fox`; `%` и `_` ищутся буквально), `group` (`species|season|theme`, иначе `400`), `fav=1` (только избранное пользователя, без initData `401`).
- В объекте арта новое поле `favorite` (в избранном ли у текущего пользователя, без initData всегда `false`).
- `POST` / `DELETE /api/gallery/:id/favorite` — в избранное и обратно, нужен initData (`401`), скрытый арт `404`. Ответ `{ favorite, count }`.
- `PUT /api/gallery/:id/tags` `{ tags: [...] }` — задать теги арта, только владелец (initData с id владельца) или `ADMIN_TOKEN`; правила те же, что у `tags` при публикации (до 8).
