import { AdminError, adminJson, encode64, decode64 } from './admin.js';

const ready = new WeakMap();
const required = ['admin_audit_events', 'admin_session_revocations', 'admin_session_expiries', 'admin_audit_events_no_update',
  'admin_audit_events_no_delete', 'admin_audit_events_no_replace',
  'admin_actions_activity_insert', 'admin_actions_activity_complete',
  'admin_actions_no_delete', 'admin_actions_no_replace', 'admin_actions_guard_update'];

export async function ensureAuditSchema(db) {
  let check = ready.get(db);
  if (!check) {
    check = (async () => {
      const [schema, columns] = await Promise.all([
        db.prepare(`SELECT name FROM sqlite_schema WHERE name IN (${required.map(() => '?').join(', ')})`)
          .bind(...required).all(),
        db.prepare('PRAGMA table_info(admin_actions)').bind().all()
      ]);
      if (schema.results?.length !== required.length || !columns.results?.some(row => row.name === 'target_text')) {
        throw new AdminError(503, '관리자 기능이 설정되지 않았어요.');
      }
    })().catch(error => { ready.delete(db); throw error; });
    ready.set(db, check);
  }
  return check;
}

export async function checkSessionRevocation(db, sessionId, nowMs) {
  await ensureAuditSchema(db);
  const revoked = await db.prepare(`SELECT session_id FROM admin_session_revocations
    WHERE session_id = ? AND expires_at > ? LIMIT ?`).bind(sessionId, nowMs, 1).first();
  if (revoked) throw new AdminError(401, '인증에 실패했어요.');
}

function encodeCursor(row) {
  return encode64(new TextEncoder().encode(JSON.stringify([row.created_at, row.id])));
}
function decodeCursor(value) {
  try {
    const parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decode64(value, 512)));
    if (!Array.isArray(parsed) || parsed.length !== 2 || typeof parsed[0] !== 'string'
      || !Number.isFinite(Date.parse(parsed[0])) || parsed[0].length > 64
      || typeof parsed[1] !== 'string' || !/^[a-z0-9_-]{1,128}$/i.test(parsed[1])
      || encodeCursor({ created_at: parsed[0], id: parsed[1] }) !== value) throw new Error('Invalid cursor');
    return parsed;
  } catch { throw new AdminError(400, '목록 커서가 올바르지 않아요.'); }
}

export async function recordExpiredSessions(db, nowMs) {
  // Reconcile server-issued sessions even if their browser was closed. The batch
  // serializes concurrent readers and never accepts identity/time from a client.
  await db.batch([
    db.prepare(`INSERT INTO admin_audit_events
      (id, event_type, actor_id, target_type, target_id, target_text, created_at)
      SELECT s.event_id, ?, s.actor_id, ?, s.actor_id, ?,
        strftime('%Y-%m-%dT%H:%M:%fZ', s.expires_at / 1000.0, 'unixepoch')
      FROM admin_session_expiries s WHERE s.expires_at <= ?
        AND NOT EXISTS (SELECT 1 FROM admin_session_revocations r WHERE r.session_id = s.session_id)
        AND NOT EXISTS (SELECT 1 FROM admin_audit_events e WHERE e.id = s.event_id)`)
      .bind('logout', 'admin', 'session_expired', nowMs),
    db.prepare('DELETE FROM admin_session_expiries WHERE expires_at <= ?').bind(nowMs)
  ]);
}

export async function listAdminLogs(request, context, contentDb, nowMs = Date.now()) {
  if (request.method !== 'GET') return adminJson({ error: '로그는 조회만 할 수 있어요.' }, 405, { Allow: 'GET' });
  const db = context.adminDb, url = new URL(request.url);
  const category = url.searchParams.get('category') || 'all';
  if (!['all', 'content', 'auth'].includes(category)) throw new AdminError(400, '로그 종류가 올바르지 않아요.');
  const size = url.searchParams.get('limit');
  if (size !== null && (!/^\d{1,9}$/.test(size) || Number(size) < 1)) throw new AdminError(400, '조회 개수가 올바르지 않아요.');
  const limit = Math.min(Number(size || 20), 50);
  const conditions = [], values = [];
  if (category !== 'all') {
    conditions.push(category === 'content' ? 'event_type IN (?, ?, ?, ?)' : 'event_type IN (?, ?)');
    values.push(...(category === 'content' ? ['hide', 'unhide', 'delete', 'force_delete'] : ['login', 'logout']));
  }
  const cursor = url.searchParams.get('cursor');
  if (cursor !== null) {
    const [createdAt, id] = decodeCursor(cursor);
    conditions.push('(created_at < ? OR (created_at = ? AND id < ?))');
    values.push(createdAt, createdAt, id);
  }
  const blockConditions = [], blockValues = [];
  if (cursor !== null) {
    const [createdAt, id] = decodeCursor(cursor);
    blockConditions.push('(created_at < ? OR (created_at = ? AND id < ?))');
    blockValues.push(createdAt, createdAt, id);
  }
  await recordExpiredSessions(db, nowMs);
  const [result, pending, blocks] = await Promise.all([
    db.prepare(`SELECT id, event_type, actor_id, target_type, target_id, target_text, created_at,
      (SELECT a.event_type FROM admin_actions a WHERE a.id = admin_audit_events.id) AS source_event_type
      FROM admin_audit_events ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''}
      ORDER BY created_at DESC, id DESC LIMIT ?`).bind(...values, limit + 1).all(),
    db.prepare('SELECT COUNT(*) AS n FROM admin_actions WHERE status = ?').bind('pending').first(),
    contentDb && category !== 'auth'
      ? (contentDb.withSession ? contentDb.withSession('first-primary') : contentDb).prepare(`SELECT id,
          CASE WHEN duration = 'unblocked' THEN 'unblock' ELSE 'block' END AS event_type,
          actor_id, target_type, target_id, target_text, created_at, duration, expires_at, reason
          FROM user_block_events ${blockConditions.length ? `WHERE ${blockConditions.join(' AND ')}` : ''}
          ORDER BY created_at DESC, id DESC LIMIT ?`).bind(...blockValues, limit + 1).all()
      : Promise.resolve({ results: [] })
  ]);
  const rows = [...(result.results || []), ...(blocks.results || [])].sort((a, b) =>
    a.created_at === b.created_at ? (a.id < b.id ? 1 : a.id > b.id ? -1 : 0) : (a.created_at < b.created_at ? 1 : -1));
  const page = rows.slice(0, limit);
  return adminJson({ logs: page.map(row => ({ id: row.id, eventType: row.source_event_type === 'report_dismiss' ? 'report_dismiss' : row.event_type, adminId: row.actor_id,
    targetType: row.target_type, targetId: row.target_id, targetText: row.target_text, createdAt: row.created_at,
    ...(row.event_type === 'logout' && row.target_text === 'session_expired' ? { reason: 'session_expired' } : {}),
    ...(row.event_type === 'block' ? { duration: row.duration, reason: row.reason,
      expiresAt: row.expires_at === null ? null : new Date(row.expires_at).toISOString() } : {}) })),
  nextCursor: rows.length > limit ? encodeCursor(page.at(-1)) : null, unconfirmedCount: Number(pending?.n || 0) });
}

export async function logoutAdmin(request, context, nowMs) {
  if (request.method !== 'POST') return adminJson({ error: '지원하지 않는 요청이에요.' }, 405, { Allow: 'POST' });
  const { adminDb: db, sessionId, expiresAt, actorId } = context;
  const createdAt = new Date(nowMs).toISOString();
  // The session identifier is not a credential. Never store the signed token.
  await db.batch([
    db.prepare(`INSERT OR IGNORE INTO admin_session_revocations (session_id, expires_at, created_at)
      VALUES (?, ?, ?)`).bind(sessionId, Date.parse(expiresAt), createdAt),
    db.prepare(`INSERT INTO admin_audit_events
      (id, event_type, actor_id, target_type, target_id, target_text, created_at)
      SELECT ?, ?, ?, ?, ?, ?, ? WHERE changes() = ?`)
      .bind(crypto.randomUUID(), 'logout', actorId, 'admin', actorId, null, createdAt, 1),
    db.prepare('DELETE FROM admin_session_expiries WHERE session_id = ?').bind(sessionId)
  ]);
  return adminJson({ ok: true });
}
