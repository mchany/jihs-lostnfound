import { discardUnattachedPhoto, tryDeleteDetachedPhoto } from '../_shared/photos.js';
import { decodePhotoData, validateComment, validateCommentCredentials, validatePost } from '../../server/validation.js';
import { hashPassword, verifyPassword } from '../_shared/security.js';
import { ensureResolvedCleanupSchema } from '../_shared/resolved-cleanup.js';
import { submitReport } from '../_shared/reports.js';
import { checkContentPassword, requirePasswordIdentity, PasswordAttemptError, passwordStorageError } from '../../server/password-attempts.js';
import { d1PasswordAttemptStore } from '../_shared/password-attempts.js';
import { ReportError } from '../../server/report-limits.js';
import { requireAuthorToken, AuthorIdentityError } from '../_shared/user-blocks.js';

const MAX_BODY_BYTES = 8 * 1024 * 1024;

function json(data, status = 200, headers = {}) {
  return Response.json(data, { status, headers: { ...headers, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
}

function errorResponse(error) {
  if (error instanceof PasswordAttemptError || error instanceof ReportError || error instanceof AuthorIdentityError) return json({ error: error.message, code: error.code,
    ...(error.retryAfter ? { retryAfter: error.retryAfter } : {}) }, error.status,
    error.retryAfter ? { 'Retry-After': String(error.retryAfter) } : {});
  const status = Number(error.status) || 500;
  return json({ error: status < 500 ? error.message : '서버에서 처리 중 문제가 생겼어요.' }, status);
}

async function checkPassword(request, env, body, record, type = 'post', id = record.id, nickname = null) {
  if (typeof env.PASSWORD_PEPPER !== 'string' || env.PASSWORD_PEPPER.length < 32) throw passwordStorageError();
  const identityId = await requirePasswordIdentity(request, env);
  let store;
  try { store = d1PasswordAttemptStore(env.DB); } catch { throw passwordStorageError(); }
  return checkContentPassword({ store, identityId, type, id,
    challengeToken: body.passwordTurnstileToken,
    verifyChallenge: token => verifyTurnstile(request, token, env.TURNSTILE_SECRET_KEY, 'password_check'),
    verify: async () => {
      const valid = await verifyPassword(String(body.password || ''), record, env.PASSWORD_PEPPER);
      return valid && (nickname === null || body.nickname === nickname);
    }
  });
}

function fail(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

const TURNSTILE_SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TURNSTILE_ACTION = 'post_create';
const MAX_TURNSTILE_TOKEN_LENGTH = 2048;

async function verifyTurnstile(request, token, secret, expectedAction = TURNSTILE_ACTION) {
  if (typeof secret !== 'string' || !secret || typeof token !== 'string' || token.length === 0 || token.length > MAX_TURNSTILE_TOKEN_LENGTH) return false;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const body = {
      secret,
      response: token,
      idempotency_key: crypto.randomUUID()
    };
    const remoteIp = request.headers.get('CF-Connecting-IP');
    if (remoteIp) body.remoteip = remoteIp;
    const response = await fetch(TURNSTILE_SITEVERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    if (!response.ok) return false;
    const result = await response.json();
    return result?.success === true
      && result.action === expectedAction
      && result.hostname === new URL(request.url).hostname;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

async function readBody(request) {
  const declaredLength = Number(request.headers.get('content-length') || 0);
  if (declaredLength > MAX_BODY_BYTES) throw fail('요청 용량이 너무 커요.', 413);
  if (!request.body) return {};
  const reader = request.body.getReader();
  let bytes = new Uint8Array();
  let byteLength = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const nextLength = byteLength + value.byteLength;
      if (nextLength > MAX_BODY_BYTES) {
        void reader.cancel().catch(() => {});
        throw fail('요청 용량이 너무 커요.', 413);
      }
      if (nextLength > bytes.length) {
        const expanded = new Uint8Array(Math.min(MAX_BODY_BYTES, Math.max(nextLength, bytes.length * 2, 1024)));
        expanded.set(bytes.subarray(0, byteLength));
        bytes = expanded;
      }
      bytes.set(value, byteLength);
      byteLength = nextLength;
    }
    return JSON.parse(new TextDecoder().decode(bytes.subarray(0, byteLength)) || '{}');
  }
  catch (error) { if (error.status) throw error; throw fail('요청 내용을 읽을 수 없어요.'); }
  finally { reader.releaseLock(); }
}

function toPublicPost(row) {
  return {
    id: row.id,
    type: row.type,
    item: row.item,
    location: row.location,
    storage: row.storage || '',
    eventDate: row.type === 'found' ? (row.found_date || '') : (row.lost_date || ''),
    eventTime: row.type === 'found' ? (row.found_time || '') : (row.lost_time || ''),
    simpleDescription: row.simple_description,
    nickname: row.nickname,
    photo: row.photo || '',
    resolved: Boolean(row.resolved),
    commentCount: Number(row.comment_count || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function toPost(row, comments = []) {
  return {
    ...toPublicPost(row),
    detailedDescription: row.detailed_description || '',
    passwordSalt: row.password_salt,
    passwordHash: row.password_hash,
    comments: comments.map(({ passwordSalt, passwordHash, ...comment }) => comment)
  };
}

function toPublicDetail(post) {
  const { passwordSalt, passwordHash, ...publicDetail } = post;
  return publicDetail;
}

let commentSchemaMigration;
async function ensureCommentSchema(db) {
  if (!commentSchemaMigration) {
    commentSchemaMigration = (async () => {
      const [commentTable, postTable] = await Promise.all([
        db.prepare('PRAGMA table_info(post_comments)').all(),
        db.prepare('PRAGMA table_info(posts)').all()
      ]);
      const commentColumns = new Set((commentTable.results || []).map(column => column.name));
      const postColumns = new Set((postTable.results || []).map(column => column.name));
      const statements = [];
      if (!commentColumns.has('password_salt') || !commentColumns.has('password_hash')) {
        statements.push(db.prepare('DELETE FROM post_comments'));
        if (!commentColumns.has('password_salt')) statements.push(db.prepare("ALTER TABLE post_comments ADD COLUMN password_salt TEXT NOT NULL DEFAULT ''"));
        if (!commentColumns.has('password_hash')) statements.push(db.prepare("ALTER TABLE post_comments ADD COLUMN password_hash TEXT NOT NULL DEFAULT ''"));
      }
      if (!postColumns.has('resolved')) statements.push(db.prepare('ALTER TABLE posts ADD COLUMN resolved INTEGER NOT NULL DEFAULT 0'));
      if (!postColumns.has('found_date')) statements.push(db.prepare("ALTER TABLE posts ADD COLUMN found_date TEXT NOT NULL DEFAULT ''"));
      if (!postColumns.has('found_time')) statements.push(db.prepare("ALTER TABLE posts ADD COLUMN found_time TEXT NOT NULL DEFAULT ''"));
      if (!postColumns.has('lost_date')) statements.push(db.prepare("ALTER TABLE posts ADD COLUMN lost_date TEXT NOT NULL DEFAULT ''"));
      if (!postColumns.has('lost_time')) statements.push(db.prepare("ALTER TABLE posts ADD COLUMN lost_time TEXT NOT NULL DEFAULT ''"));
      if (statements.length) {
        try {
          await db.batch(statements);
        } catch (error) {
          const [refreshedComments, refreshedPosts] = await Promise.all([
            db.prepare('PRAGMA table_info(post_comments)').all(),
            db.prepare('PRAGMA table_info(posts)').all()
          ]);
          const readyComments = new Set((refreshedComments.results || []).map(column => column.name));
          const readyPosts = new Set((refreshedPosts.results || []).map(column => column.name));
          if (!readyComments.has('password_salt') || !readyComments.has('password_hash') || !readyPosts.has('resolved')
            || !readyPosts.has('found_date') || !readyPosts.has('found_time')
            || !readyPosts.has('lost_date') || !readyPosts.has('lost_time')) throw error;
        }
      }
      const legacy = await db.prepare("SELECT COUNT(*) AS count FROM post_comments WHERE password_salt = '' OR password_hash = ''").first();
      if (Number(legacy?.count || 0) > 0) await db.prepare('DELETE FROM post_comments').run();
      await ensureResolvedCleanupSchema(db);
    })().catch(error => {
      commentSchemaMigration = null;
      throw error;
    });
  }
  return commentSchemaMigration;
}

async function listPosts(db) {
  const result = await db.prepare(`
    SELECT p.*, COUNT(c.id) AS comment_count
    FROM posts p LEFT JOIN post_comments c ON c.post_id = p.id AND c.hidden = 0
    WHERE p.hidden = 0
    GROUP BY p.id ORDER BY p.created_at DESC
  `).bind().all();
  return (result.results || []).map(toPublicPost);
}

async function getPost(db, id) {
  const row = await db.prepare(`
    SELECT p.*, COUNT(c.id) AS comment_count
    FROM posts p LEFT JOIN post_comments c ON c.post_id = p.id AND c.hidden = 0
    WHERE p.id = ? AND p.hidden = 0 GROUP BY p.id LIMIT 1
  `).bind(id).first();
  if (!row) return null;
  const result = await db.prepare('SELECT id, nickname, content, created_at FROM post_comments WHERE post_id = ? AND hidden = 0 ORDER BY created_at ASC').bind(id).all();
  const comments = (result.results || []).map(comment => ({ id: comment.id, nickname: comment.nickname, content: comment.content, createdAt: comment.created_at }));
  return toPost(row, comments);
}

async function storePhoto(bucket, dataUrl) {
  if (!dataUrl) return '';
  const { bytes, mimeType, extension } = decodePhotoData(dataUrl);
  const filename = `${crypto.randomUUID()}.${extension}`;
  await bucket.put(filename, bytes, { httpMetadata: { contentType: mimeType } });
  return `/uploads/${filename}`;
}

async function handle(request, env) {
  const { pathname } = new URL(request.url);
  const method = request.method;
  // Validate identity before consuming the single-use creation Turnstile token.
  const authorToken = method === 'POST' && (pathname === '/api/posts'
    || /^\/api\/posts\/[0-9a-f-]+\/comments$/i.test(pathname)) ? await requireAuthorToken(request, env) : null;

  if (pathname === '/api/config' && method === 'GET') {
    return json({
      turnstileSiteKey: env.TURNSTILE_SITE_KEY || '',
      turnstileEnabled: Boolean(env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET_KEY)
    });
  }

  let createInput = null;
  if (pathname === '/api/posts' && method === 'POST') {
    const body = await readBody(request);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail('게시물 정보를 확인해 주세요.');
    const { turnstileToken, ...postBody } = body;
    createInput = validatePost(postBody, { creating: true });
    if (!await verifyTurnstile(request, turnstileToken, env.TURNSTILE_SECRET_KEY)) {
      return json({ error: '자동 등록 확인에 실패했어요. 다시 인증해 주세요.' }, 403);
    }
  }

  if (!env.DB || !env.IMAGES) throw new Error('Cloudflare D1(DB)와 R2(IMAGES) 바인딩을 설정해 주세요.');
  await ensureCommentSchema(env.DB);

  if (pathname === '/api/posts' && method === 'GET') return json({ posts: await listPosts(env.DB) });

  if (pathname === '/api/posts' && method === 'POST') {
    const input = createInput;
    const passwordFields = await hashPassword(input.password, env.PASSWORD_PEPPER);
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    const photo = await storePhoto(env.IMAGES, input.photoData);
    try {
      await env.DB.prepare(`
        INSERT INTO posts (id, type, item, location, storage, found_date, found_time, lost_date, lost_time, simple_description, detailed_description, nickname, photo, password_salt, password_hash, created_at, updated_at, author_token)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(id, input.type, input.item, input.location, input.storage,
        input.type === 'found' ? input.eventDate : '', input.type === 'found' ? input.eventTime : '',
        input.type === 'lost' ? input.eventDate : '', input.type === 'lost' ? input.eventTime : '',
        input.simpleDescription, input.detailedDescription, input.nickname, photo, passwordFields.passwordSalt, passwordFields.passwordHash, now, now, authorToken).run();
    } catch (error) {
      await discardUnattachedPhoto(env.DB, env.IMAGES, photo);
      throw error;
    }
    return json({ posts: await listPosts(env.DB) }, 201);
  }

  const report = /^\/api\/posts\/([0-9a-f-]+)(?:\/comments\/([0-9a-f-]+))?\/report$/i.exec(pathname);
  if (report) {
    if (method !== 'POST') return json({ error: '지원하지 않는 요청이에요.' }, 405);
    return json(await submitReport(request, env, report[1], report[2] || null), 201);
  }
  const match = pathname.match(/^\/api\/posts\/([0-9a-f-]+)(?:\/(verify|resolve|comments)(?:\/([0-9a-f-]+))?)?$/i);
  if (!match) return json({ error: '요청한 경로를 찾을 수 없어요.' }, 404);
  const [, id, action, commentId] = match;
  const post = await getPost(env.DB, id);
  if (!post) return json({ error: '게시물을 찾을 수 없어요.' }, 404);

  if (!action && method === 'GET') return json({ post: toPublicDetail(post) });

  if (action === 'verify' && method === 'POST') {
    const body = await readBody(request);
    if (!await checkPassword(request, env, body, post)) return json({ error: '비밀번호가 맞지 않아요.' }, 403);
    return json({ ok: true });
  }

  if (action === 'resolve' && method === 'POST') {

    const body = await readBody(request);
    if (typeof body.resolved !== 'boolean') return json({ error: '변경할 상태를 확인해 주세요.' }, 400);
    if (!await checkPassword(request, env, body, post)) return json({ error: '비밀번호가 맞지 않아요.' }, 403);
    const resolvedAt = new Date().toISOString();
    await env.DB.prepare(`UPDATE posts
      SET resolved = ?,
          resolved_at = CASE WHEN ? = 1 THEN COALESCE(resolved_at, ?) ELSE NULL END,
          updated_at = ?
      WHERE id = ?`)
      .bind(body.resolved ? 1 : 0, body.resolved ? 1 : 0, resolvedAt, resolvedAt, id).run();
    return json({ posts: await listPosts(env.DB) });
  }

  if (action === 'comments' && !commentId && method === 'POST') {

    const body = await readBody(request);
    const input = validateComment(body);
    if (!await verifyTurnstile(request, body.turnstileToken, env.TURNSTILE_SECRET_KEY, 'comment_create')) {
      return json({ error: '자동 등록 확인에 실패했어요. 다시 인증해 주세요.' }, 403);
    }
    const passwordFields = await hashPassword(input.password, env.PASSWORD_PEPPER);
    const created = { id: crypto.randomUUID(), ...input, ...passwordFields, createdAt: new Date().toISOString() };
    await env.DB.prepare('INSERT INTO post_comments (id, post_id, nickname, content, password_salt, password_hash, created_at, author_token) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(created.id, id, created.nickname, created.content, passwordFields.passwordSalt, passwordFields.passwordHash, created.createdAt, authorToken).run();
    const result = await env.DB.prepare('SELECT id, nickname, content, created_at FROM post_comments WHERE post_id = ? AND hidden = 0 ORDER BY created_at ASC').bind(id).all();
    const comments = (result.results || []).map(item => ({ id: item.id, nickname: item.nickname, content: item.content, createdAt: item.created_at }));
    return json({ comments }, 201);
  }

  if (action === 'comments' && commentId && (method === 'PUT' || method === 'DELETE')) {

    const body = await readBody(request);
    const credentials = validateCommentCredentials(body);
    const row = await env.DB.prepare('SELECT id, nickname, password_salt, password_hash FROM post_comments WHERE id = ? AND post_id = ? AND hidden = 0 LIMIT 1').bind(commentId, id).first();
    if (!row) return json({ error: '댓글을 찾을 수 없어요.' }, 404);
    const passwordValid = await checkPassword(request, env, { ...body, ...credentials },
      { passwordSalt: row.password_salt, passwordHash: row.password_hash }, 'comment', commentId, row.nickname);
    if (!passwordValid) return json({ error: '닉네임 또는 비밀번호가 맞지 않아요.' }, 403);
    if (method === 'PUT') {
      const input = validateComment(body);
      if (!await verifyTurnstile(request, body.turnstileToken, env.TURNSTILE_SECRET_KEY, 'comment_update')) {
        return json({ error: '자동 등록 확인에 실패했어요. 다시 인증해 주세요.' }, 403);
      }
      await env.DB.prepare('UPDATE post_comments SET content = ? WHERE id = ? AND post_id = ?')
        .bind(input.content, commentId, id).run();
    } else {
      await env.DB.prepare('DELETE FROM post_comments WHERE id = ? AND post_id = ?')
        .bind(commentId, id).run();
    }
    const result = await env.DB.prepare('SELECT id, nickname, content, created_at FROM post_comments WHERE post_id = ? AND hidden = 0 ORDER BY created_at ASC').bind(id).all();
    const comments = (result.results || []).map(item => ({ id: item.id, nickname: item.nickname, content: item.content, createdAt: item.created_at }));
    return json({ comments });
  }

  if (!action && method === 'PUT') {
    const body = await readBody(request);
    if (!await checkPassword(request, env, body, post)) return json({ error: '비밀번호가 맞지 않아요.' }, 403);
    const input = validatePost(body);
    if (!await verifyTurnstile(request, body.turnstileToken, env.TURNSTILE_SECRET_KEY, 'post_update')) {
      return json({ error: '자동 등록 확인에 실패했어요. 다시 인증해 주세요.' }, 403);
    }
    const previousPhoto = post.photo || '';
    const changePhoto = input.photoData !== previousPhoto;
    const photo = changePhoto ? await storePhoto(env.IMAGES, input.photoData) : previousPhoto;
    const updatedAt = new Date().toISOString();
    try {
      const result = await env.DB.prepare(`
        UPDATE posts SET type = ?, item = ?, location = ?, storage = ?, found_date = ?, found_time = ?,
          lost_date = ?, lost_time = ?, simple_description = ?, detailed_description = ?, nickname = ?,
          photo = CASE WHEN ? THEN ? ELSE photo END, updated_at = ?
        WHERE id = ? AND hidden = 0 AND (? = 0 OR photo = ?)
      `).bind(input.type, input.item, input.location, input.storage,
        input.type === 'found' ? input.eventDate : '', input.type === 'found' ? input.eventTime : '',
        input.type === 'lost' ? input.eventDate : '', input.type === 'lost' ? input.eventTime : '',
        input.simpleDescription, input.detailedDescription, input.nickname, Number(changePhoto), photo, updatedAt,
        id, Number(changePhoto), previousPhoto).run();
      if (!result.meta?.changes) throw fail('게시물이 변경되었어요. 다시 확인해 주세요.', 409);
    } catch (error) {
      if (changePhoto) await discardUnattachedPhoto(env.DB, env.IMAGES, photo);
      throw error;
    }
    if (changePhoto) await tryDeleteDetachedPhoto(env.DB, env.IMAGES, previousPhoto);
    return json({ posts: await listPosts(env.DB) });
  }

  if (!action && method === 'DELETE') {
    const body = await readBody(request);
    if (!await checkPassword(request, env, body, post)) return json({ error: '비밀번호가 맞지 않아요.' }, 403);
    const result = await env.DB.prepare('DELETE FROM posts WHERE id = ? AND hidden = 0').bind(id).run();
    if (!result.meta?.changes) throw fail('게시물이 변경되었어요. 다시 확인해 주세요.', 409);
    await tryDeleteDetachedPhoto(env.DB, env.IMAGES, post.photo);
    return json({ posts: await listPosts(env.DB) });
  }

  return json({ error: '지원하지 않는 요청이에요.' }, 405);
}

export async function onRequest(context) {
  try { return await handle(context.request, context.env); }
  catch (error) {
    if ((Number(error.status) || 500) >= 500) {
      // Log no request data or raw database errors.
      const error = new Error('Public API processing failed.');
      console.error(error);
    }
    return errorResponse(error);
  }
}
