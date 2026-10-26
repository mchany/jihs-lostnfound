import { passwordNetworkToken } from '../../server/password-attempts.js';
import { AdminError, adminJson } from './admin.js';

export const BLOCK_DURATIONS = Object.freeze({ '1d': 86400000, '7d': 604800000, permanent: null });
const TOKEN = /^public-password:v1:network:[a-f0-9]{64}$/;
export function primaryDatabase(db) { return db.withSession ? db.withSession('first-primary') : db; }

export async function requestAuthorToken(request, env) {
  // Only Cloudflare's connection address is trusted; cookies and caller IDs play no part.
  return passwordNetworkToken(env.PASSWORD_PEPPER, request.headers.get('CF-Connecting-IP'));
}

export function authorBlockColumns(alias = '') {
  const token = `${alias ? alias + '.' : ''}author_token`;
  const active = `b.token = ${token} AND (b.expires_at IS NULL OR b.expires_at > ?)`;
  return `${token} IS NOT NULL AS can_block,
    EXISTS (SELECT 1 FROM user_blocks b WHERE ${active}) AS author_blocked,
    (SELECT b.expires_at FROM user_blocks b WHERE ${active}) AS block_expires_at`;
}
export function authorBlockResult(row) {
  return { canBlock: Boolean(row.can_block), authorBlocked: Boolean(row.author_blocked),
    blockExpiresAt: row.block_expires_at == null ? null : new Date(row.block_expires_at).toISOString() };
}

export async function blockAuthor(request, env, type, id, actorId) {
  if (Number(request.headers.get('Content-Length') || 0) > 1024) throw new AdminError(413, '요청 용량이 너무 커요.');
  let body;
  try {
    // Read at most 1 KiB, including clients without Content-Length.
    const reader = request.body?.getReader();
    const chunks = []; let size = 0;
    if (reader) {
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 1024) { await reader.cancel(); throw new AdminError(413, '요청 용량이 너무 커요.'); }
          chunks.push(value);
        }
      } finally { reader.releaseLock(); }
    }
    const bytes = new Uint8Array(size); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch (error) { if (error instanceof AdminError) throw error; throw new AdminError(400, '차단 기간을 선택해 주세요.'); }
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1
    || typeof body.duration !== 'string' || !Object.hasOwn(BLOCK_DURATIONS, body.duration)) throw new AdminError(400, '차단 기간을 선택해 주세요.');
  const db = primaryDatabase(env.DB);
  const table = type === 'post' ? 'posts' : 'post_comments';
  const row = await db.prepare(`SELECT author_token, nickname FROM ${table} WHERE id = ?`).bind(id).first();
  if (!row) throw new AdminError(404, '항목을 찾을 수 없어요.');
  if (!TOKEN.test(row.author_token || '')) throw new AdminError(409, '이전 글에는 작성자 식별 정보가 없어 차단할 수 없어요.');
  const now = Date.now();
  const expiresAt = BLOCK_DURATIONS[body.duration] === null ? null : now + BLOCK_DURATIONS[body.duration];
  const blocksCurrentNetwork = row.author_token === await requestAuthorToken(request, env);
  // Snapshot the creator, never the editor/reporter. The trigger commits the immutable
  // audit event in the same transaction; a failed audit rolls the block back too.
  const result = await db.prepare(`INSERT INTO user_blocks
    (token, id, duration, expires_at, actor_id, target_type, target_id, target_text, created_at)
    SELECT author_token, ?, ?, ?, ?, ?, id, nickname, ? FROM ${table} WHERE id = ? AND author_token = ?
    ON CONFLICT(token) DO UPDATE SET id = excluded.id, duration = excluded.duration,
      expires_at = excluded.expires_at, actor_id = excluded.actor_id, target_type = excluded.target_type,
      target_id = excluded.target_id, target_text = excluded.target_text, created_at = excluded.created_at`)
    .bind(crypto.randomUUID(), body.duration, expiresAt, actorId, type, new Date(now).toISOString(), id, row.author_token).run();
  if (result.success === false) throw new Error('Block could not be saved');
  if (!(Number(result.meta?.changes) > 0)) throw new AdminError(409, '항목이 변경되었어요. 목록을 새로고침해 주세요.');
  return adminJson({ ok: true, duration: body.duration, expiresAt: expiresAt === null ? null : new Date(expiresAt).toISOString(), blocksCurrentNetwork });
}
