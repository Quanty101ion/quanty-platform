# Сообщество: XP, уровни, достижения, топы

Код: `src/community.ts`. Таблицы создаются сами (`CREATE TABLE IF NOT EXISTS`): `profiles`, `xp_log`, `achievements`, `account_links`, `xp_optout`, `link_codes`, `dc_art_posts`. Существующие данные не трогаются.

## awardXp(userId, reason, opts?)

Единая точка начисления XP. Синхронная, не бросает исключений, результат можно игнорировать.

```ts
import { awardXp } from './community.ts';

awardXp('tg:123', 'vote', { eventKey: `option:${optionId}`, name });          // голос (уже подключено через onVoteCast в db.ts)
awardXp(idea.user_key, 'idea_submitted', { eventKey: `idea:${id}` });         // идея (уже в features.addIdea)
awardXp(idea.user_key, 'idea_accepted', { eventKey: `idea:${id}` });          // идею взяли (уже в features.decideIdea)
// лайки идей (для Код-В): лайкнувшему и автору
awardXp(likerKey, 'like_given', { eventKey: `like:idea:${id}`, targetUserId: idea.user_key });
awardXp(idea.user_key, 'like_received', { eventKey: `like:idea:${id}:${likerKey}`, targetUserId: likerKey });
```

- `userId`: `tg:<id>` или `dc:<id>`; связанный Discord автоматически пишется в Telegram-профиль.
- `eventKey`: идемпотентность — одна и та же тройка (user, reason, eventKey) начисляется один раз навсегда.
- `targetUserId`: действие над своим контентом не даёт XP (`blocked: 'self'`).
- Результат: `{ ok, awarded, blocked?, userKey, xp, level, leveledUp, newAchievements }`. `blocked`: `unknown_reason`, `bad_user`, `opted_out`, `self`, `duplicate`, `cooldown`, `reason_daily_cap`, `daily_cap`, `db_error` (ошибка SQLite, пишется в лог).
- Все лимиты проверяются внутри одной транзакции `BEGIN IMMEDIATE` вместе с записью.
- Новая причина — строка в `XP_RULES`.

## Антифарм

| reason | XP | в сутки | кулдаун |
|---|---|---|---|
| vote | 5 | 5 | — |
| idea_submitted | 10 | 3 | — |
| idea_accepted | 50 | — | — |
| like_given | 1 | 20 | 5 с |
| like_received | 2 | 30 | — |
| discord_message | 2 | 30 | 60 с |
| art_reaction | 2 | 10 | — |

Плюс общий потолок 300 XP за 24 ч (кроме `idea_accepted`). Голос за тот же вариант повторно не даёт XP. Сообщения и реакции в Discord считаются только на сервере сообщества (`DISCORD_GUILD_ID`, а если он не задан, то основной сервер бота) и без чтения текста. Message Content нужен только для идей из обычных сообщений в #идеи-артов (см. `docs/discord-server.md`). Реакции на арт в Telegram считаются только в привязанном канале и его группе обсуждения.

## Уровни

Порог уровня L: `25·L·(L−1)` XP → 2 = 50, 3 = 150, 4 = 300, 5 = 500, 10 = 2250. Хук `onLevelUp(e)` — Discord выдаёт роль из `DISCORD_LEVEL_ROLES` и пишет анонс в канал из `/setlevelchannel`.

## Где видно

- Mini App, вкладка «Голосование»: «🏆 Мой профиль» (уровень, прогресс, достижения, выключатель XP, код для Discord) и «🔥 Топ» (неделя / всё время).
- Telegram: `/profile`, `/top`, `/top all`, `/link`, `/xp on|off`.
- Discord: `/rank [user]`, `/top [period]`, `/link code`, `/xp mode`, `/setlevelchannel` (владелец).
- Роль «Чемпион недели» (`DISCORD_CHAMPION_ROLE_ID`): раз в час проверка, в новую неделю роль снимается с прошлого и выдаётся №1 прошлой недели. Неделя — с понедельника 00:00 по Екатеринбургу.

## Связка Telegram ↔ Discord

`/link` в боте (или кнопка в Mini App) даёт 6-значный код на 10 минут → `/link code:…` в Discord. XP, история, достижения и opt-out Discord переносятся в Telegram-профиль; связь строго один к одному (`UNIQUE` на `tg_key`). После 5 неверных кодов за 10 минут `/link` для этого пользователя блокируется на 10 минут; при 30 неверных кодах за 10 минут от всех пользователей все ожидающие коды гасятся.

## Opt-out

`/xp off` (или выключатель в Mini App): XP не начисляется, пользователь не попадает в топы. Накопленное не удаляется, `/xp on` возвращает.
