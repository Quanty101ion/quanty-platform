export const TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';

export async function tg(method: string, body: Record<string, unknown> = {}) {
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const j: any = await r.json().catch(() => ({ ok: false }));
  if (!j.ok) console.error(`[tg] ${method} failed: ${j.description || r.status}`);
  return j;
}
