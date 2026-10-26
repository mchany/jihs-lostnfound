import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { hashPassword, verifyPassword } from './server/security.js';
import { getPosts, findPost, insertPost, replacePost, removePost, appendComment, findComment, replaceComment, removeComment, savePhoto, removePhoto, reportContent } from './server/storage.js';
import { validatePost, validateComment, validateCommentCredentials } from './server/validation.js';
import { checkContentPassword, requirePasswordIdentity, memoryPasswordAttemptStore, PasswordAttemptError, passwordAttemptKeys } from './server/password-attempts.js';
import { handleAnonymousIdentity } from './server/anonymous-identity.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_ROOT = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT) || 3000;
const MAX_BODY_BYTES = 8 * 1024 * 1024;
const passwordAttempts = memoryPasswordAttemptStore();
// Existing local reporting HMAC only; password rate limits use the signed cookie.
const localRateSecret = process.env.PASSWORD_PEPPER ?? crypto.randomBytes(32).toString('hex');

function publicPost(post) {
  const { passwordSalt, passwordHash, comments, detailedDescription, reporters, reportCount, reportHidden, hidden, hiddenAt, ...summary } = post;
  return { ...summary, commentCount: Array.isArray(comments) ? comments.filter(comment => !comment.hidden).length : 0 };
}
function publicComment(comment) {
  const { passwordSalt, passwordHash, reporters, reportCount, reportHidden, hidden, hiddenAt, ...result } = comment;
  return result;
}
function detailedPost(post) {
  return { ...publicPost(post), detailedDescription: post.detailedDescription || '', comments: (post.comments || []).filter(comment => !comment.hidden).map(publicComment) };
}
const visiblePosts = async () => (await getPosts()).filter(post => !post.hidden).map(publicPost);
const localReportLimits = new Map();
function send(res, status, payload, headers = {}) {
  res.writeHead(status, {
    ...headers,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(JSON.stringify(payload));
}
function fail(res, status, error) { send(res, status, { error }); }

async function checkPassword(req, body, record, type = 'post', id = record.id, nickname = null) {
  const request = new Request(new URL(req.url, `http://${req.headers.host || 'localhost'}`), {
    method: req.method, headers: { ...(req.headers.cookie ? { Cookie: req.headers.cookie } : {}),
      ...(req.headers.origin ? { Origin: req.headers.origin } : {}),
      ...(req.headers['sec-fetch-site'] ? { 'Sec-Fetch-Site': req.headers['sec-fetch-site'] } : {}) }
  });
  const identityId = await requirePasswordIdentity(request,
    { ANONYMOUS_ID_SECRET: process.env.ANONYMOUS_ID_SECRET }, { localDevelopment: true });
  return checkContentPassword({ store: passwordAttempts, identityId, type, id, challengeToken: body.passwordTurnstileToken,
    verifyChallenge: token => verifyTurnstile(req, token, 'password_check'),
    verify: async () => {
      const valid = await verifyPassword(String(body.password || ''), record);
      return valid && (nickname === null || body.nickname === nickname);
    }
  });
}

const TURNSTILE_SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TURNSTILE_ACTION = 'post_create';
const MAX_TURNSTILE_TOKEN_LENGTH = 2048;

async function verifyTurnstile(req, token, expectedAction = TURNSTILE_ACTION) {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (typeof secret !== 'string' || !secret || typeof token !== 'string' || token.length === 0 || token.length > MAX_TURNSTILE_TOKEN_LENGTH) return false;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const body = {
      secret,
      response: token,
      idempotency_key: crypto.randomUUID()
    };
    const remoteIp = req.headers['cf-connecting-ip'];
    if (typeof remoteIp === 'string' && remoteIp) body.remoteip = remoteIp;
    const response = await fetch(TURNSTILE_SITEVERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    if (!response.ok) return false;
    const result = await response.json();
    const hostname = new URL(req.url, 'http://' + (req.headers.host || 'localhost')).hostname;
    return result?.success === true
      && result.action === expectedAction
      && result.hostname === hostname;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('요청 용량이 너무 커요.'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { reject(Object.assign(new Error('요청 내용을 읽을 수 없어요.'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

function serveStatic(res, pathname) {
  let decoded;
  try { decoded = decodeURIComponent(pathname); }
  catch { res.writeHead(400).end(); return; }

  const adminPage = ['/staff728419', '/staff728419.html', '/staff728419/'].includes(decoded);
  const relative = adminPage ? 'staff728419.html' : decoded === '/' ? 'index.html' : decoded.slice(1);
  const isPublicFile = new Set(['staff728419.html', 'css/admin.css', 'index.html', 'detail.html', 'styles.css', 'tokens.css', 'base.css', 'components.css', 'detail.css', 'theme.css', 'school-emblem.png', 'school-emblem-dark.png']).has(relative);
  const isFont = /^fonts\/[A-Za-z0-9-]+\.woff2$/i.test(relative);
  const isScript = /^js\/[a-z\d-]+\.js$/i.test(relative);
  const isUpload = /^uploads\/[a-f\d-]+\.(?:jpg|png|webp|gif)$/i.test(relative);
  if (!isPublicFile && !isScript && !isUpload && !isFont) { res.writeHead(404).end('Not found'); return; }

  const staticRoot = isUpload ? ROOT : PUBLIC_ROOT;
  const target = path.resolve(staticRoot, relative);
  if (!target.startsWith(`${staticRoot}${path.sep}`) || !fs.existsSync(target) || !fs.statSync(target).isFile()) {
    res.writeHead(404).end('Not found');
    return;
  }
  const types = {
    '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8', '.png': 'image/png',
    '.jpg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.woff2': 'font/woff2'
  };
  const adminHeaders = {};
  if (adminPage) {
    const headerLines = fs.readFileSync(path.join(PUBLIC_ROOT, '_headers'), 'utf8').split(/\r?\n/);
    for (const line of headerLines) {
      const match = /^  ([^:]+): (.+)$/.exec(line);
      if (match) adminHeaders[match[1]] = match[2];
    }
  }
  res.writeHead(200, {
    'Content-Type': types[path.extname(target).toLowerCase()] || 'application/octet-stream',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': target.endsWith('.html') ? 'no-cache' : 'public, max-age=3600',
    ...adminHeaders
  });
  fs.createReadStream(target).pipe(res);
}

async function route(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;
  if (pathname === '/api/identity') {
    const headers = new Headers();
    for (const name of ['origin', 'cookie', 'sec-fetch-site']) if (req.headers[name]) headers.set(name, req.headers[name]);
    const response = await handleAnonymousIdentity(new Request(url, { method: req.method, headers }),
      { ANONYMOUS_ID_SECRET: process.env.ANONYMOUS_ID_SECRET }, { localDevelopment: true });
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(req.method === 'HEAD' ? undefined : await response.text()); return;
  }
  if (pathname.startsWith('/uploads/')) {
    if ((await getPosts()).some(post => post.hidden && post.photo === pathname)) return fail(res, 404, '사진을 찾을 수 없어요.');
  }
  const report = /^\/api\/posts\/([0-9a-f-]+)(?:\/comments\/([0-9a-f-]+))?\/report$/i.exec(pathname);
  if (report) {
    if (req.method !== 'POST') return fail(res, 405, '지원하지 않는 요청이에요.');
    if (req.headers.origin !== url.origin || (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')) return fail(res, 403, '같은 사이트에서 다시 신고해 주세요.');
    const postId = report[1].toLowerCase(), commentId = report[2]?.toLowerCase() || null;
    const network = req.socket.remoteAddress || 'unknown';
    const { pair: reporter } = await passwordAttemptKeys(localRateSecret, network, commentId ? 'comment' : 'post', commentId || postId);
    const post = await findPost(postId);
    const target = commentId ? post?.comments?.find(comment => comment.id === commentId) : post;
    if (target?.reporters?.includes(reporter)) return fail(res, 409, '이미 신고한 게시글입니다.');
    const now = Date.now();
    for (const [key, value] of localReportLimits) if (value.resetAt <= now) localReportLimits.delete(key);
    const limit = localReportLimits.get(network) || { count: 0, resetAt: now + 3600000 };
    limit.count++; localReportLimits.set(network, limit);
    if (limit.count > 20) return fail(res, 429, '신고 요청이 많아요. 한 시간 뒤 다시 시도해 주세요.');
    reportContent(postId, commentId, reporter);
    return send(res, 201, { ok: true });
  }

  if (pathname === '/api/config' && req.method === 'GET') {
    return send(res, 200, {
      turnstileSiteKey: process.env.TURNSTILE_SITE_KEY || '',
      turnstileEnabled: Boolean(process.env.TURNSTILE_SITE_KEY && process.env.TURNSTILE_SECRET_KEY)
    });
  }
  if (pathname === '/api/posts' && req.method === 'GET') {
    return send(res, 200, { posts: await visiblePosts() });
  }
  if (pathname === '/api/posts' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(res, 400, '게시물 정보를 확인해 주세요.');
    const { turnstileToken, ...postBody } = body;
    const input = validatePost(postBody, { creating: true });
    if (!await verifyTurnstile(req, turnstileToken)) return fail(res, 403, '자동 등록 확인에 실패했어요. 다시 인증해 주세요.');
    const passwordFields = await hashPassword(input.password);
    const now = new Date().toISOString();
    let photo = '';
    try { photo = await savePhoto(input.photoData); }
    catch (error) { throw error; }
    const post = {
      id: cryptoRandomId(), type: input.type, item: input.item, location: input.location,
      storage: input.storage, simpleDescription: input.simpleDescription,
      detailedDescription: input.detailedDescription, nickname: input.nickname,
      photo, comments: [], resolved: false, createdAt: now, updatedAt: now, ...passwordFields
    };
    await insertPost(post);
    return send(res, 201, { posts: await visiblePosts() });
  }

  const match = pathname.match(/^\/api\/posts\/([0-9a-f-]+)(?:\/(verify|resolve|comments)(?:\/([0-9a-f-]+))?)?$/i);
  if (match) {
    const [, id, action, commentId] = match;
    const post = await findPost(id);
    if (!post || post.hidden) return fail(res, 404, '게시물을 찾을 수 없어요.');

    if (!action && req.method === 'GET') return send(res, 200, { post: detailedPost(post) });
    if (action === 'verify' && req.method === 'POST') {
      const body = await readBody(req);
      if (!await checkPassword(req, body, post)) return fail(res, 403, '비밀번호가 맞지 않아요.');
      return send(res, 200, { ok: true });
    }
    if (action === 'resolve' && req.method === 'POST') {

      const body = await readBody(req);
      if (typeof body.resolved !== 'boolean') return fail(res, 400, '변경할 상태를 확인해 주세요.');
      if (!await checkPassword(req, body, post)) return fail(res, 403, '비밀번호가 맞지 않아요.');
      await replacePost(id, { ...post, resolved: body.resolved, updatedAt: new Date().toISOString() });
      return send(res, 200, { posts: await visiblePosts() });
    }
    if (action === 'comments' && req.method === 'POST' && !commentId) {

      const body = await readBody(req);
      const input = validateComment(body);
      if (!await verifyTurnstile(req, body.turnstileToken, 'comment_create')) return fail(res, 403, '자동 등록 확인에 실패했어요. 다시 인증해 주세요.');
      const passwordFields = await hashPassword(input.password);
      const { password, ...commentFields } = input;
      const created = { id: cryptoRandomId(), ...commentFields, ...passwordFields, createdAt: new Date().toISOString() };
      const comments = (await appendComment(id, created)).filter(comment => !comment.hidden).map(publicComment);
      return send(res, 201, { comments });
    }
    if (action === 'comments' && commentId && ['PUT', 'DELETE'].includes(req.method)) {
      const comment = await findComment(id, commentId);
      if (!comment || comment.hidden) return fail(res, 404, '댓글을 찾을 수 없어요.');
      const body = await readBody(req);
      const credentials = validateCommentCredentials(body);
      const passwordValid = await checkPassword(req, { ...body, ...credentials }, comment, 'comment', commentId, comment.nickname);
      if (!passwordValid) return fail(res, 403, '닉네임 또는 비밀번호가 맞지 않아요.');
      if (req.method === 'PUT') {
        const input = validateComment(body);
        if (!await verifyTurnstile(req, body.turnstileToken, 'comment_update')) return fail(res, 403, '자동 등록 확인에 실패했어요. 다시 인증해 주세요.');
        const updated = { ...comment, content: input.content, updatedAt: new Date().toISOString() };
        return send(res, 200, { comments: (await replaceComment(id, updated)).filter(comment => !comment.hidden).map(publicComment) });
      }
      if (req.method === 'DELETE') {
        return send(res, 200, { comments: (await removeComment(id, commentId)).filter(comment => !comment.hidden).map(publicComment) });
      }
    }
    if (!action && req.method === 'PUT') {
      const body = await readBody(req);
      if (!await checkPassword(req, body, post)) return fail(res, 403, '비밀번호가 맞지 않아요.');
      const input = validatePost(body);
      if (!await verifyTurnstile(req, body.turnstileToken, 'post_update')) return fail(res, 403, '자동 등록 확인에 실패했어요. 다시 인증해 주세요.');
      let photo = post.photo || '';
      if (input.photoData === '') photo = '';
      else if (input.photoData !== post.photo) photo = await savePhoto(input.photoData);
      const updated = {
        ...post, type: input.type, item: input.item, location: input.location,
        storage: input.storage, simpleDescription: input.simpleDescription,
        detailedDescription: input.detailedDescription, nickname: input.nickname,
        photo, resolved: Boolean(post.resolved), updatedAt: new Date().toISOString()
      };
      await replacePost(id, updated);
      if (post.photo && post.photo !== photo) await removePhoto(post.photo);
      return send(res, 200, { posts: await visiblePosts() });
    }
    if (!action && req.method === 'DELETE') {
      const body = await readBody(req);
      if (!await checkPassword(req, body, post)) return fail(res, 403, '비밀번호가 맞지 않아요.');
      return send(res, 200, { posts: (await removePost(id)).filter(post => !post.hidden).map(publicPost) });
    }
  }

  if (pathname.startsWith('/api/')) return fail(res, 404, '요청한 경로를 찾을 수 없어요.');
  if (req.method !== 'GET') { res.writeHead(405).end('Method not allowed'); return; }
  serveStatic(res, pathname);
}

function cryptoRandomId() { return crypto.randomUUID(); }

const server = http.createServer((req, res) => {
  route(req, res).catch(error => {
    if (!res.headersSent && !res.destroyed && error instanceof PasswordAttemptError) send(res, error.status,
      { error: error.message, code: error.code, ...(error.retryAfter ? { retryAfter: error.retryAfter } : {}) },
      error.retryAfter ? { 'Retry-After': String(error.retryAfter) } : {});
    else if (!res.headersSent && !res.destroyed) fail(res, error.status || 500, error.status ? error.message : '서버에서 처리 중 문제가 생겼어요.');
    else res.destroy();
  });
});

server.listen(PORT, '0.0.0.0', () => console.log(`중일분실물DB is running at http://localhost:${PORT}`));
