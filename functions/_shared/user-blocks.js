import { readAnonymousIdentity } from '../../server/anonymous-identity.js';
import { AdminError, adminJson, encode64, decode64 } from './admin.js';

export const MAX_BLOCK_DAYS = 36500;
export const MAX_BLOCK_REASON = 500;
const MAX_BLOCK_BODY_BYTES = 4096;
function blockDays(duration) {
  if (duration === 'permanent') return null;
  if (typeof duration !== 'string' || !/^[1-9]\d{0,4}d$/.test(duration)
    || Number(duration.slice(0, -1)) > MAX_BLOCK_DAYS) throw new AdminError(400, `차단 기간은 1~${MAX_BLOCK_DAYS}일 또는 영구로 선택해 주세요.`);
  return Number(duration.slice(0, -1));
}
const TOKEN = /^cookie-author:v1:[a-f0-9]{64}$/;
export class AuthorIdentityError extends Error {
  constructor(status, message, code) { super(message); Object.assign(this, { status, code }); }
}
export function primaryDatabase(db) { return db.withSession ? db.withSession('first-primary') : db; }

export async function requestAuthorToken(request, env) {
  // Read-only verification: no cookie issuance, IP fallback, or caller-supplied ID.
  const identity = await readAnonymousIdentity(request, env);
  if (!identity) return null;
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(
    JSON.stringify(['user-block-cookie:v1', identity.id])));
  return 'cookie-author:v1:' + [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function requireAuthorToken(request, env) {
  if (request.headers.get('Origin') !== new URL(request.url).origin
    || (request.headers.has('Sec-Fetch-Site') && request.headers.get('Sec-Fetch-Site') !== 'same-origin')) {
    throw new AuthorIdentityError(403, '같은 사이트에서 다시 작성해 주세요.', 'AUTHOR_ORIGIN_REJECTED');
  }
  let token;
  try { token = await requestAuthorToken(request, env); }
  catch { throw new AuthorIdentityError(503, '작성자 식별 기능을 일시적으로 사용할 수 없어요.', 'AUTHOR_ID_UNAVAILABLE'); }
  if (!token) throw new AuthorIdentityError(428, '작성하려면 익명 식별 쿠키를 허용해 주세요.', 'ANONYMOUS_ID_REQUIRED');
  return token;
}

export function authorBlockColumns(alias = '') {
  const token = `${alias ? alias + '.' : ''}author_token`;
  const active = `b.token = ${token} AND (b.expires_at IS NULL OR b.expires_at > ?)`;
  return `(length(${token}) = 81 AND substr(${token}, 1, 17) = 'cookie-author:v1:'
      AND substr(${token}, 18) NOT GLOB '*[^0-9a-f]*') AS can_block,
    EXISTS (SELECT 1 FROM user_blocks b WHERE ${active}) AS author_blocked,
    (SELECT b.expires_at FROM user_blocks b WHERE ${active}) AS block_expires_at`;
}
export function authorBlockResult(row) {
  return { canBlock: Boolean(row.can_block), authorBlocked: Boolean(row.author_blocked),
    blockExpiresAt: row.block_expires_at == null ? null : new Date(row.block_expires_at).toISOString() };
}

function blockCursor(row) {
  return encode64(new TextEncoder().encode(JSON.stringify([row.created_at, row.id])));
}

export async function listUserBlocks(db, url, now = Date.now()) {
  const size = url.searchParams.get('limit');
  if (size !== null && (!/^\d{1,9}$/.test(size) || Number(size) < 1)) throw new AdminError(400, '조회 개수가 올바르지 않아요.');
  const limit = Math.min(Number(size || 20), 50);
  const conditions = ['(expires_at IS NULL OR expires_at > ?)'], values = [now];
  const cursor = url.searchParams.get('cursor');
  if (cursor !== null) {
    try {
      const [createdAt, id, ...extra] = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decode64(cursor, 512)));
      if (extra.length || typeof createdAt !== 'string' || createdAt.length > 64 || !Number.isFinite(Date.parse(createdAt))
        || typeof id !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id)
        || blockCursor({ created_at: createdAt, id }) !== cursor) throw new Error('Invalid cursor');
      conditions.push('(created_at < ? OR (created_at = ? AND id < ?))');
      values.push(createdAt, createdAt, id);
    } catch { throw new AdminError(400, '목록 커서가 올바르지 않아요.'); }
  }
  const result = await db.prepare(`SELECT id, duration, expires_at, actor_id, target_type, target_id, target_text, created_at, reason
    FROM user_blocks WHERE ${conditions.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT ?`)
    .bind(...values, limit + 1).all();
  const rows = result.results || [], page = rows.slice(0, limit);
  return adminJson({ blocks: page.map(row => ({ id: row.id, nickname: row.target_text, adminId: row.actor_id,
    targetType: row.target_type, targetId: row.target_id, createdAt: row.created_at, duration: row.duration, reason: row.reason,
    expiresAt: row.expires_at === null ? null : new Date(row.expires_at).toISOString() })),
  nextCursor: rows.length > limit ? blockCursor(page.at(-1)) : null });
}

export async function unblockUser(db, id, actorId, now = Date.now()) {
  const eventId = crypto.randomUUID();
  // The selected block UUID is replaced by every reblock. A stale confirmation
  // can never release a newer block, even when both operations share a timestamp.
  // Audit insertion and release commit together, including audit-trigger failure.
  const results = await db.batch([
    db.prepare(`INSERT INTO user_block_events
      (id, token, duration, expires_at, actor_id, target_type, target_id, target_text, created_at, reason)
      SELECT ?, token, 'unblocked', ?, ?, target_type, target_id, target_text, ?, reason FROM user_blocks
      WHERE id = ? AND (expires_at IS NULL OR expires_at > ?)`)
      .bind(eventId, now, actorId, new Date(now).toISOString(), id, now),
    db.prepare(`DELETE FROM user_blocks WHERE id = ? AND EXISTS
      (SELECT 1 FROM user_block_events e WHERE e.id = ? AND e.token = user_blocks.token)`)
      .bind(id, eventId)
  ]);
  if (results.some(result => result.success === false)) throw new Error('Unblock transaction failed');
  if (!(Number(results[1]?.meta?.changes) > 0)) throw new AdminError(409, '차단 상태가 변경되었어요. 목록을 새로고침해 주세요.');
  return adminJson({ ok: true });
}

export async function blockAuthor(request, env, type, id, actorId) {
  if (Number(request.headers.get('Content-Length') || 0) > MAX_BLOCK_BODY_BYTES) throw new AdminError(413, '요청 용량이 너무 커요.');
  let body;
  try {
    // Bound the UTF-8 body, including clients without Content-Length.
    const reader = request.body?.getReader();
    const chunks = []; let size = 0;
    if (reader) {
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > MAX_BLOCK_BODY_BYTES) { await reader.cancel(); throw new AdminError(413, '요청 용량이 너무 커요.'); }
          chunks.push(value);
        }
      } finally { reader.releaseLock(); }
    }
    const bytes = new Uint8Array(size); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch (error) { if (error instanceof AdminError) throw error; throw new AdminError(400, '차단 기간을 선택해 주세요.'); }
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 2
    || !Object.hasOwn(body, 'duration') || !Object.hasOwn(body, 'reason')) throw new AdminError(400, '차단 기간과 사유를 입력해 주세요.');
  const days = blockDays(body.duration);
  if (typeof body.reason !== 'string') throw new AdminError(400, '차단 사유를 입력해 주세요.');
  const reason = body.reason.replace(/\r\n?/g, '\n').trim();
  if (!reason || reason.length > MAX_BLOCK_REASON || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(reason)) {
    throw new AdminError(400, `차단 사유는 1~${MAX_BLOCK_REASON}자로 입력해 주세요.`);
  }
  const db = primaryDatabase(env.DB);
  const table = type === 'post' ? 'posts' : 'post_comments';
  const row = await db.prepare(`SELECT author_token, nickname FROM ${table} WHERE id = ?`).bind(id).first();
  if (!row) throw new AdminError(404, '항목을 찾을 수 없어요.');
  if (!TOKEN.test(row.author_token || '')) throw new AdminError(409, '이전 글에는 작성자 식별 정보가 없어 차단할 수 없어요.');
  const now = Date.now();
  const expiresAt = days === null ? null : now + days * 86400000;
  const blocksCurrentBrowser = row.author_token === await requestAuthorToken(request, env);
  // Snapshot the creator, never the editor/reporter. The trigger commits the immutable
  // audit event in the same transaction; a failed audit rolls the block back too.
  const result = await db.prepare(`INSERT INTO user_blocks
    (token, id, duration, expires_at, actor_id, target_type, target_id, target_text, created_at, reason)
    SELECT author_token, ?, ?, ?, ?, ?, id, nickname, ?, ? FROM ${table} WHERE id = ? AND author_token = ?
    ON CONFLICT(token) DO UPDATE SET id = excluded.id, duration = excluded.duration,
      expires_at = excluded.expires_at, actor_id = excluded.actor_id, target_type = excluded.target_type,
      target_id = excluded.target_id, target_text = excluded.target_text, created_at = excluded.created_at, reason = excluded.reason`)
    .bind(crypto.randomUUID(), body.duration, expiresAt, actorId, type, new Date(now).toISOString(), reason, id, row.author_token).run();
  if (result.success === false) throw new Error('Block could not be saved');
  if (!(Number(result.meta?.changes) > 0)) throw new AdminError(409, '항목이 변경되었어요. 목록을 새로고침해 주세요.');
  return adminJson({ ok: true, duration: body.duration, reason, expiresAt: expiresAt === null ? null : new Date(expiresAt).toISOString(), blocksCurrentBrowser });
}
