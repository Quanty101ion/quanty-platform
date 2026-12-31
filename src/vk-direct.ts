/** Admin-only direct publication of an original art, linked to its Telegram message for deduplication. */
import { db } from './db.ts';
import { postArtToVk, verifyVkArt, vkCaption } from './vkpost.ts';
import { vkGroupId } from './vkauth.ts';
import { sniffImage } from './publish.ts';
import { noteVkPost, vkBackfillState } from './vk-backfill.ts';

let busy = false;

export function directVkStatus(from: number, to: number) {
  return db.prepare(`SELECT tg_message_id AS tgMessageId, status, vk_post_id AS postId, vk_url AS url, caption, error
    FROM vk_backfill WHERE tg_message_id BETWEEN ? AND ? ORDER BY tg_message_id`).all(from, to);
}

export async function publishDirectVk(tgMessageId: number, bytes: Uint8Array, rawCaption: unknown) {
  if (!Number.isSafeInteger(tgMessageId) || tgMessageId <= 0) return { code: 400, body: { error: 'Некорректный Telegram id' } };
  if (rawCaption != null && (typeof rawCaption !== 'string' || rawCaption.length > 4000)) return { code: 400, body: { error: 'Некорректная подпись' } };
  const image = sniffImage(bytes);
  if (!image) return { code: 400, body: { error: 'VK принимает JPEG, PNG или WEBP' } };
  if (vkGroupId() !== 240416218) return { code: 409, body: { error: 'Настроена другая группа VK' } };
  if (busy || vkBackfillState() === 'running') return { code: 409, body: { error: 'Другая публикация VK уже выполняется' } };
  const existing = db.prepare(`SELECT status, vk_post_id, vk_url, caption FROM vk_backfill WHERE tg_message_id = ?`).get(tgMessageId) as any;
  if (existing) return { code: existing.status === 'posted' ? 200 : 409, body: {
    existing: true, status: existing.status, postId: existing.vk_post_id, url: existing.vk_url, caption: existing.caption,
  } };
  const hub = db.prepare(`SELECT id, vk_url, vk_post_id FROM published_arts
    WHERE (tg_message_id = ? OR tg_url LIKE ?) AND (COALESCE(vk_url, '') != '' OR COALESCE(vk_post_id, 0) != 0) LIMIT 1`)
    .get(tgMessageId, `%/${tgMessageId}`) as any;
  if (hub) return { code: 409, body: { error: 'Арт уже опубликован в VK', url: hub.vk_url, postId: hub.vk_post_id } };
  const count = Number((db.prepare('SELECT COUNT(*) AS c FROM vk_post_log WHERE ts > ?').get(Date.now() - 86400_000) as any).c);
  if (count >= 40) return { code: 429, body: { error: 'Достигнут дневной лимит VK-публикаций Hub' } };

  busy = true;
  const caption = vkCaption(rawCaption);
  try {
    db.prepare(`INSERT INTO vk_backfill (tg_message_id, status, caption, updated_at) VALUES (?, 'posting', ?, ?)`)
      .run(tgMessageId, caption, Date.now());
    const result = await postArtToVk(bytes, image.mime, process.env, { force: true, caption });
    if (result.status !== 'posted') {
      const error = result.status === 'failed' ? result.error : result.reason;
      db.prepare(`UPDATE vk_backfill SET status = 'uncertain', error = ?, updated_at = ? WHERE tg_message_id = ?`)
        .run(error.slice(0, 300), Date.now(), tgMessageId);
      return { code: 502, body: result };
    }
    db.prepare(`UPDATE vk_backfill SET status = 'posted', vk_post_id = ?, vk_url = ?, error = '', updated_at = ? WHERE tg_message_id = ?`)
      .run(result.postId, result.url, Date.now(), tgMessageId);
    db.prepare(`UPDATE published_arts SET vk_url = ?, vk_post_id = ? WHERE (tg_message_id = ? OR tg_url LIKE ?) AND COALESCE(vk_url, '') = ''`)
      .run(result.url, result.postId, tgMessageId, `%/${tgMessageId}`);
    noteVkPost({ postId: result.postId, source: 'live' });
    const verification = await verifyVkArt(result.postId);
    return { code: 200, body: { ...result, caption, verification } };
  } finally {
    busy = false;
  }
}
