import { AdminError, requireAdmin, checkAdminOrigin, adminJson, adminErrorResponse, recordAdminAction, updateAdminActionStatus } from './admin.js';
import { PHOTO_FILENAME, deletePhoto } from './photos.js';
import { authorBlockColumns, authorBlockResult, blockAuthor, primaryDatabase, listUserBlocks, unblockUser } from './user-blocks.js';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const WAIT_MESSAGE = '숨김 후 7일이 지나야 영구 삭제할 수 있어요.';
// Explicit public/admin-safe columns: never select password material here.
const POST_COLUMNS = `p.id, p.type, p.item, p.nickname, p.location, p.storage,
  p.found_date, p.found_time, p.lost_date, p.lost_time, p.simple_description,
  p.detailed_description, p.photo, p.created_at, p.updated_at,
  p.resolved, p.resolved_at, p.hidden, p.hidden_at, p.report_count, p.report_hidden`;
const COMMENT_COLUMNS = 'id, post_id, nickname, content, created_at, hidden, hidden_at, report_count, report_hidden';

function invalid(message = '요청 정보를 확인해 주세요.') { return new AdminError(400, message); }
function missing(type) { return new AdminError(404, type === 'post' ? '게시물을 찾을 수 없어요.' : '댓글을 찾을 수 없어요.'); }
function validateId(id) {
  if (!UUID.test(id)) throw invalid('올바른 id를 입력해 주세요.');
  return id;
}
async function requireEmptyBody(request) {
  // Incoming zero-byte POSTs may still expose a readable body stream.
  // Inspect bytes, without buffering an arbitrary request payload.
  const reader = request.body?.getReader();
  if (!reader) return;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return;
      if (value.byteLength) {
        await reader.cancel().catch(() => {});
        throw invalid('차단 해제 요청에는 본문을 보내지 마세요.');
      }
    }
  } finally { reader.releaseLock(); }
}
function deletionTime(row) {
  if (!row.hidden || !row.hidden_at) return null;
  const hiddenAt = Date.parse(row.hidden_at);
  if (!Number.isFinite(hiddenAt) || !Number.isFinite(new Date(hiddenAt + WEEK_MS).getTime())) return null;
  return new Date(hiddenAt + WEEK_MS).toISOString();
}
function postResult(row, detail = false) {
  const post = {
    id: row.id, type: row.type, item: row.item, nickname: row.nickname, ...authorBlockResult(row),
    location: row.location, storage: row.storage,
    eventDate: row.type === 'found' ? row.found_date : row.lost_date,
    eventTime: row.type === 'found' ? row.found_time : row.lost_time,
    simpleDescription: row.simple_description, photo: row.photo,
    createdAt: row.created_at, updatedAt: row.updated_at,
    resolved: Boolean(row.resolved), resolvedAt: row.resolved_at,
    hidden: Boolean(row.hidden), hiddenAt: row.hidden_at, reportCount: row.report_count, reportHidden: Boolean(row.report_hidden),
    deletableAfter: deletionTime(row), commentCount: Number(row.comment_count || 0)
  };
  if (detail) post.detailedDescription = row.detailed_description;
  return post;
}
function commentResult(row) {
  return { id: row.id, postId: row.post_id, nickname: row.nickname, content: row.content, ...authorBlockResult(row),
    createdAt: row.created_at, hidden: Boolean(row.hidden), hiddenAt: row.hidden_at, reportCount: row.report_count, reportHidden: Boolean(row.report_hidden),
    deletableAfter: deletionTime(row) };
}

function encodeCursor(row) {
  return btoa(JSON.stringify([row.created_at, row.id])).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function decodeCursor(cursor) {
  if (!cursor || cursor.length > 512 || !/^[A-Za-z0-9_-]+$/.test(cursor)) throw invalid('목록 커서가 올바르지 않아요.');
  try {
    const text = atob(cursor.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(cursor.length / 4) * 4, '='));
    const values = JSON.parse(text);
    if (!Array.isArray(values) || values.length !== 2 || typeof values[0] !== 'string'
      || values[0].length > 64 || !Number.isFinite(Date.parse(values[0]))
      || typeof values[1] !== 'string' || !UUID.test(values[1])) throw new Error('Invalid cursor');
    if (encodeCursor({ created_at: values[0], id: values[1] }) !== cursor) throw new Error('Noncanonical cursor');
    return values;
  } catch { throw invalid('목록 커서가 올바르지 않아요.'); }
}

async function listPosts(db, url) {
  const status = url.searchParams.get('status') || 'all';
  if (!['all', 'visible', 'hidden'].includes(status)) throw invalid('목록 상태가 올바르지 않아요.');
  const limitInput = url.searchParams.get('limit');
  if (limitInput !== null && (!/^\d{1,9}$/.test(limitInput) || Number(limitInput) < 1)) throw invalid('조회 개수가 올바르지 않아요.');
  const limit = Math.min(Number(limitInput || 20), 50);
  const q = (url.searchParams.get('q') || '').trim();
  if (q.length > 200) throw invalid('검색어는 200자 이내로 입력해 주세요.');
  const conditions = [], values = [];
  if (status !== 'all') { conditions.push('p.hidden = ?'); values.push(status === 'hidden' ? 1 : 0); }
  if (q) {
    const pattern = `%${q.replace(/[\\%_]/g, char => `\\${char}`)}%`;
    conditions.push("(p.item LIKE ? ESCAPE '\\' OR p.nickname LIKE ? ESCAPE '\\' OR p.location LIKE ? ESCAPE '\\')");
    values.push(pattern, pattern, pattern);
  }
  const cursor = url.searchParams.get('cursor');
  if (cursor !== null) {
    const [createdAt, id] = decodeCursor(cursor);
    conditions.push('(p.created_at < ? OR (p.created_at = ? AND p.id < ?))');
    values.push(createdAt, createdAt, id);
  }
  const now = Date.now();
  const result = await db.prepare(`SELECT ${POST_COLUMNS}, ${authorBlockColumns('p')},
    (SELECT COUNT(c.id) FROM post_comments c WHERE c.post_id = p.id) AS comment_count
    FROM posts p ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''}
    ORDER BY p.created_at DESC, p.id DESC LIMIT ?`).bind(now, now, ...values, limit + 1).all();
  const rows = result.results || [];
  const page = rows.slice(0, limit);
  return adminJson({ posts: page.map(row => postResult(row)),
    nextCursor: rows.length > limit ? encodeCursor(page.at(-1)) : null });
}

async function listReports(db, url) {
  const kind = url.searchParams.get('type') || 'all';
  if (!['all', 'post', 'comment'].includes(kind)) throw invalid('신고 종류가 올바르지 않아요.');
  const input = url.searchParams.get('limit');
  if (input !== null && (!/^\d{1,9}$/.test(input) || Number(input) < 1)) throw invalid('조회 개수가 올바르지 않아요.');
  const limit = Math.min(Number(input || 20), 50);
  const conditions = [], values = [];
  if (kind !== 'all') { conditions.push('target_type = ?'); values.push(kind); }
  if (url.searchParams.has('cursor')) {
    const [createdAt, id] = decodeCursor(url.searchParams.get('cursor'));
    conditions.push('(created_at < ? OR (created_at = ? AND id < ?))');
    values.push(createdAt, createdAt, id);
  }
  const now = Date.now();
  const result = await db.prepare(`SELECT *, ${authorBlockColumns('targets')} FROM (
    SELECT 'post' AS target_type, id, id AS post_id, item AS title, nickname,
      simple_description AS content, detailed_description, created_at, hidden, hidden_at, report_count, report_hidden,
      hidden AS parent_hidden, author_token FROM posts WHERE report_count > 0
    UNION ALL
    SELECT 'comment', c.id, c.post_id, p.item, c.nickname, c.content, '', c.created_at,
      c.hidden, c.hidden_at, c.report_count, c.report_hidden, p.hidden, c.author_token
      FROM post_comments c JOIN posts p ON p.id = c.post_id WHERE c.report_count > 0
    ) targets ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''}
    ORDER BY created_at DESC, id DESC LIMIT ?`).bind(now, now, ...values, limit + 1).all();
  const rows = result.results || [], page = rows.slice(0, limit);
  return adminJson({ reports: page.map(row => ({ id: row.id, type: row.target_type, postId: row.post_id,
    title: row.title, nickname: row.nickname, content: row.content, detailedDescription: row.detailed_description, ...authorBlockResult(row),
    createdAt: row.created_at, hidden: Boolean(row.hidden), hiddenAt: row.hidden_at,
    reportCount: row.report_count, reportHidden: Boolean(row.report_hidden), parentHidden: Boolean(row.parent_hidden) })),
    nextCursor: rows.length > limit ? encodeCursor(page.at(-1)) : null });
}

async function detailPost(db, id) {
  const now = Date.now();
  const row = await db.prepare(`SELECT ${POST_COLUMNS}, ${authorBlockColumns('p')},
    (SELECT COUNT(c.id) FROM post_comments c WHERE c.post_id = p.id) AS comment_count
    FROM posts p WHERE p.id = ? LIMIT ?`).bind(now, now, id, 1).first();
  if (!row) throw missing('post');
  const comments = await db.prepare(`SELECT ${COMMENT_COLUMNS}, ${authorBlockColumns()} FROM post_comments
    WHERE post_id = ? ORDER BY created_at ASC, id ASC`).bind(now, now, id).all();
  return adminJson({ post: { ...postResult(row, true), comments: (comments.results || []).map(commentResult) } });
}


async function setHidden(db, adminDb, type, id, hidden, nowMs, actorId, dismiss = false) {
  // Table identifiers come solely from this fixed allowlist, never request data.
  const table = type === 'post' ? 'posts' : 'post_comments';
  const textColumn = type === 'post' ? 'item' : 'content';
  const row = await db.prepare(`SELECT id, hidden, hidden_at, report_count, report_hidden, ${textColumn} AS target_text
    FROM ${table} WHERE id = ? LIMIT ?`).bind(id, 1).first();
  if (!row) throw missing(type);
  if (dismiss && row.report_count === 0) throw new AdminError(409, '이미 검토한 신고예요. 목록을 새로고침해 주세요.');
  const action = hidden ? 'hide' : 'unhide';
  // Record intent before changing content; the final immutable event follows completion.
  const auditId = await recordAdminAction(adminDb, action, type, id, 'pending', actorId, dismiss ? 'report_dismiss' : action, row.target_text);
  const timestamp = new Date(nowMs).toISOString();
  const statement = hidden
    ? db.prepare(`UPDATE ${table} SET hidden = ?, report_hidden = 0, hidden_at =
        CASE WHEN hidden = ? THEN COALESCE(hidden_at, ?) ELSE ? END
        WHERE id = ? AND hidden = ? AND hidden_at IS ? AND ${textColumn} IS ? AND report_count = ? AND report_hidden = ?`)
      .bind(1, 1, timestamp, timestamp, id, row.hidden, row.hidden_at, row.target_text, row.report_count, row.report_hidden)
    : db.prepare(`UPDATE ${table} SET hidden = ?, hidden_at = ?, report_count = 0, report_hidden = 0
        WHERE id = ? AND hidden = ? AND hidden_at IS ? AND ${textColumn} IS ? AND report_count = ? AND report_hidden = ?`)
      .bind(dismiss && !row.report_hidden ? row.hidden : 0, dismiss && !row.report_hidden ? row.hidden_at : null,
        id, row.hidden, row.hidden_at, row.target_text, row.report_count, row.report_hidden);
  try {
    const result = await statement.run();
    // D1 includes report-review trigger writes in changes; the unique target is
    // changed iff the count is positive. Zero still detects a stale snapshot.
    if (!(Number(result.meta?.changes) > 0)) {
      const current = await db.prepare(`SELECT id FROM ${table} WHERE id = ? LIMIT ?`).bind(id, 1).first();
      if (!current) throw missing(type);
      throw new AdminError(409, '항목이 변경되었어요. 다시 시도해 주세요.');
    }
  } catch (error) {
    try { await updateAdminActionStatus(adminDb, auditId, 'failed'); }
    catch { console.error(new Error('Administrator visibility failure status could not be saved.')); }
    throw error;
  }
  try { await updateAdminActionStatus(adminDb, auditId, 'ok'); }
  catch {
    const error = new Error('Administrator visibility audit failed after content update.');
    console.error(error);
  }
  return adminJson({ ok: true });
}

async function deleteItem(db, adminDb, images, type, id, force, nowMs, actorId) {
  const table = type === 'post' ? 'posts' : 'post_comments';
  const textColumn = type === 'post' ? 'item' : 'content';
  const selection = `id, hidden, hidden_at, ${textColumn} AS target_text${type === 'post' ? ', photo' : ''}`;
  const row = await db.prepare(`SELECT ${selection} FROM ${table} WHERE id = ? LIMIT ?`).bind(id, 1).first();
  if (!row) throw missing(type);
  const eligibleAt = deletionTime(row);
  if (!force && (!eligibleAt || Date.parse(eligibleAt) > nowMs)) throw new AdminError(409, WAIT_MESSAGE);
  // Match the snapshot so an intervening restore/re-hide/photo edit cannot bypass
  // the grace period or delete a different image. Recheck time inside the DELETE.
  const conditions = ['id = ?', 'hidden = ?', 'hidden_at IS ?', `${textColumn} IS ?`];
  const values = [id, row.hidden, row.hidden_at, row.target_text];
  if (type === 'post') { conditions.push('photo = ?'); values.push(row.photo); }
  if (!force) { conditions.push('hidden = ? AND julianday(hidden_at) <= julianday(?)'); values.push(1, new Date(nowMs - WEEK_MS).toISOString()); }
  const statement = db.prepare(`DELETE FROM ${table} WHERE ${conditions.join(' AND ')}`).bind(...values);
  // ADMIN_DB commits the intent before any destructive write to DB.
  // If this insert fails, execution never reaches DELETE or R2.
  const action = force ? 'force_delete' : 'delete';
  const auditId = await recordAdminAction(adminDb, action, type, id, 'pending', actorId, action, row.target_text);
  try {
    const result = await statement.run();
    // Cascaded comments/reports also count in D1's total changes.
    if (!(Number(result.meta?.changes) > 0)) {
      const current = await db.prepare(`SELECT id FROM ${table} WHERE id = ? LIMIT ?`).bind(id, 1).first();
      if (!current) throw missing(type);
      throw new AdminError(409, force ? '항목이 변경되었어요. 다시 시도해 주세요.' : WAIT_MESSAGE);
    }
  } catch (error) {
    try { await updateAdminActionStatus(adminDb, auditId, 'failed'); }
    catch {
      const error = new Error('Administrator deletion audit failure status could not be saved.');
      console.error(error);
    }
    throw error;
  }
  try { await updateAdminActionStatus(adminDb, auditId, 'ok'); }
  catch {
    // The content has already been deleted; retain pending for reconciliation.
    const error = new Error('Administrator deletion audit completion status could not be saved.');
    console.error(error);
  }
  // The content deletion and comment cascade complete before the R2 call.
  if (type === 'post') {
    try { await deletePhoto(images, row.photo); }
    catch {
      const error = new Error('Administrator image deletion failed after database deletion.');
      console.error(error);
    }
  }
  return adminJson({ ok: true });
}

async function adminPhoto(images, filename) {
  if (!PHOTO_FILENAME.test(filename)) throw invalid('사진 파일명이 올바르지 않아요.');
  if (!images) throw new AdminError(503, '사진 저장소가 설정되지 않았어요.');
  const object = await images.get(filename);
  if (!object) throw new AdminError(404, '사진을 찾을 수 없어요.');
  const metadata = new Headers();
  object.writeHttpMetadata(metadata);
  const headers = new Headers({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', etag: object.httpEtag });
  for (const name of ['Content-Type', 'Content-Encoding', 'Content-Language']) {
    if (metadata.has(name)) headers.set(name, metadata.get(name));
  }
  return new Response(object.body, { headers });
}

export async function handleModerationRequest(request, env) {
  try {
    const { adminDb, actorId } = await requireAdmin(request, env);
    if (!env.DB) throw new AdminError(503, '관리자 기능이 설정되지 않았어요.');
    const db = primaryDatabase(env.DB);
    checkAdminOrigin(request);
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/$/, '');
    const nowMs = Date.now();
    if (path === '/api/admin/blocks') {
      if (request.method !== 'GET') return adminJson({ error: '지원하지 않는 요청이에요.' }, 405, { Allow: 'GET' });
      return await listUserBlocks(db, url, nowMs);
    }
    const release = /^\/api\/admin\/blocks\/([^/]+)\/unblock$/.exec(path);
    if (release) {
      const id = validateId(release[1]);
      if (request.method !== 'POST') return adminJson({ error: '지원하지 않는 요청이에요.' }, 405, { Allow: 'POST' });
      await requireEmptyBody(request);
      return await unblockUser(db, id, actorId, nowMs);
    }
    if (path === '/api/admin/posts' && request.method === 'GET') return await listPosts(db, url);
    if (path === '/api/admin/reports' && request.method === 'GET') return await listReports(db, url);
    const photo = /^\/api\/admin\/uploads\/([^/]+)$/.exec(path);
    if (photo && request.method === 'GET') {
      let filename;
      try { filename = decodeURIComponent(photo[1]); } catch { throw invalid('사진 파일명이 올바르지 않아요.'); }
      return await adminPhoto(env.IMAGES, filename);
    }
    const match = /^\/api\/admin\/(posts|comments)\/([^/]+)(?:\/(hide|unhide|dismiss-reports|block))?$/.exec(path);
    if (!match) return adminJson({ error: '요청한 경로를 찾을 수 없어요.' }, 404);
    const [, resource, inputId, action] = match;
    const id = validateId(inputId);
    const type = resource === 'posts' ? 'post' : 'comment';
    if (action === 'block') {
      if (request.method !== 'POST') return adminJson({ error: '지원하지 않는 요청이에요.' }, 405);
      return await blockAuthor(request, env, type, id, actorId);
    }
    if (!action && type === 'post' && request.method === 'GET') return await detailPost(db, id);
    if (action && request.method === 'POST') return await setHidden(db, adminDb, type, id, action === 'hide', nowMs, actorId, action === 'dismiss-reports');
    if (!action && request.method === 'DELETE') return await deleteItem(db, adminDb, env.IMAGES, type, id, url.searchParams.get('force') === '1', nowMs, actorId);
    return adminJson({ error: '지원하지 않는 요청이에요.' }, 405);
  } catch (error) {
    return adminErrorResponse(error);
  }
}
