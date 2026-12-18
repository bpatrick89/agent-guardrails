import { utc } from './time.js';

/**
 * Insert an inbox entry once. Returns true if it was new.
 * The unique (source, ref) pair is what makes every check idempotent:
 * the job can run every minute and still report each incident one time.
 */
export async function reportOnce(db, { source, ref, title, body = '', urgent = false }, nowMs) {
  const row = await db
    .prepare(
      `INSERT INTO inbox (source, ref, title, body, urgent, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6)
       ON CONFLICT (source, ref) DO NOTHING
       RETURNING id`,
    )
    .bind(source, ref, title, body, urgent ? 1 : 0, utc(nowMs))
    .first();
  return Boolean(row);
}

/**
 * Optional push notification. Disabled unless PUSH_URL is configured as a
 * secret. A failed push is not retried: the inbox entry is the record.
 */
export async function push(env, title, body, priority = 'high') {
  if (!env.PUSH_URL || !/^https:\/\//.test(env.PUSH_URL)) return false;
  try {
    const res = await fetch(env.PUSH_URL, {
      method: 'POST',
      headers: { Title: title, Priority: priority },
      body,
    });
    return res.ok;
  } catch {
    return false;
  }
}
