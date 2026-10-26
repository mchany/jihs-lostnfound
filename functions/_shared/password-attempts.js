import { PASSWORD_LIMITS as LIMIT, PASSWORD_PREFIX } from '../../server/password-attempts.js';

export function d1PasswordAttemptStore(database) {
  // Writes and the decision snapshot share one primary-backed transaction.
  const db = typeof database.withSession === 'function' ? database.withSession('first-primary') : database;
  const upsert = `ON CONFLICT(key) DO UPDATE SET
    count = CASE WHEN rate_limits.reset_at <= ? THEN 1 ELSE MIN(rate_limits.count + 1, ?) END,
    reset_at = CASE WHEN rate_limits.reset_at <= ? THEN excluded.reset_at ELSE rate_limits.reset_at END`;
  return {
    async reserve(keys, now) {
      const results = await db.batch([
        db.prepare(`INSERT INTO rate_limits (key, count, reset_at) VALUES (?, 1, ?) ${upsert}`)
          .bind(keys.pair, now + LIMIT.window, now, LIMIT.pair + 1, now),
        db.prepare(`INSERT INTO rate_limits (key, count, reset_at) SELECT ?, 1, ?
          WHERE EXISTS (SELECT 1 FROM rate_limits WHERE key = ? AND count <= ? AND reset_at > ?) ${upsert}`)
          .bind(keys.burst, now + LIMIT.burstWindow, keys.pair, LIMIT.pair, now, now, LIMIT.burst + 1, now),
        db.prepare(`INSERT INTO rate_limits (key, count, reset_at) SELECT ?, 1, ?
          WHERE EXISTS (SELECT 1 FROM rate_limits WHERE key = ? AND count <= ? AND reset_at > ?)
          AND EXISTS (SELECT 1 FROM rate_limits WHERE key = ? AND count <= ? AND reset_at > ?) ${upsert}`)
          .bind(keys.browser, now + LIMIT.window, keys.pair, LIMIT.pair, now, keys.burst, LIMIT.burst, now,
            now, LIMIT.browserChallenge + 1, now),
        db.prepare('SELECT key, count, reset_at FROM rate_limits WHERE key IN (?, ?, ?, ?) AND reset_at > ?')
          .bind(keys.pair, keys.burst, keys.browser, keys.failure, now),
        // Retire expired IP/HMAC password buckets as well as expired cookie buckets.
        // Report counters and persisted report identities are outside these ranges.
        db.prepare(`DELETE FROM rate_limits WHERE key IN (SELECT key FROM rate_limits
          WHERE ((key >= ? AND key < ?) OR (key >= ? AND key < ?)) AND reset_at <= ? LIMIT ?)`)
          .bind(PASSWORD_PREFIX, PASSWORD_PREFIX + '\uffff', 'public-password:v1:', 'public-password:v1:\uffff', now, 100)
      ]);
      if (results.some(result => result.success === false)) throw new Error('Password attempt transaction failed');
      const rows = new Map((results[3]?.results || []).map(row => [row.key, row]));
      return Object.fromEntries(Object.entries(keys).map(([name, key]) => [name, rows.get(key)]));
    },
    async failure(keys, now) {
      const result = await db.prepare(`INSERT INTO rate_limits (key, count, reset_at) VALUES (?, 1, ?) ${upsert}`)
        .bind(keys.failure, now + LIMIT.window, now, LIMIT.targetFailures, now).run();
      if (result.success === false || !(Number(result.meta?.changes) > 0)) throw new Error('Password failure could not be recorded');
    }
  };
}
