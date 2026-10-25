import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { hashPassword, verifyPassword } from './server/security.js';
import { getPosts, findPost, insertPost, replacePost, removePost, appendComment, findComment, replaceComment, removeComment, savePhoto, removePhoto } from './server/storage.js';
import { validatePost, validateComment, validateCommentCredentials } from './server/validation.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_ROOT = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT) || 3000;
const MAX_BODY_BYTES = 8 * 1024 * 1024;

function publicPost(post) {
  const { passwordSalt, passwordHash, comments, detailedDescription, ...summary } = post;
  return { ...summary, commentCount: Array.isArray(comments) ? comments.length : 0 };
}
function publicComment(comment) {
  const { passwordSalt, passwordHash, ...result } = comment;
  return result;
}
function detailedPost(post) {
  const { passwordSalt, passwordHash, ...result } = post;
  return { ...result, comments: (post.comments || []).map(publicComment) };
}
function send(res, status, payload) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(JSON.stringify(payload));
}
function fail(res, status, error) { send(res, status, { error }); }

const TURNSTILE_SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TURNSTILE_ACTION = 'post_create';
const MAX_TURNSTILE_TOKEN_LENGTH = 2048;

async function verifyTurnstile(req, token) {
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
      && result.action === TURNSTILE_ACTION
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

  if (pathname === '/api/config' && req.method === 'GET') {
    return send(res, 200, {
      turnstileSiteKey: process.env.TURNSTILE_SITE_KEY || '',
      turnstileEnabled: Boolean(process.env.TURNSTILE_SITE_KEY && process.env.TURNSTILE_SECRET_KEY)
    });
  }
  if (pathname === '/api/posts' && req.method === 'GET') {
    return send(res, 200, { posts: (await getPosts()).map(publicPost) });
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
    return send(res, 201, { posts: (await getPosts()).map(publicPost) });
  }

  const match = pathname.match(/^\/api\/posts\/([0-9a-f-]+)(?:\/(verify|resolve|comments)(?:\/([0-9a-f-]+))?)?$/i);
  if (match) {
    const [, id, action, commentId] = match;
    const post = await findPost(id);
    if (!post) return fail(res, 404, '게시물을 찾을 수 없어요.');

    if (!action && req.method === 'GET') return send(res, 200, { post: detailedPost(post) });
    if (action === 'verify' && req.method === 'POST') {
      const body = await readBody(req);
      if (!await verifyPassword(String(body.password || ''), post)) return fail(res, 403, '비밀번호가 맞지 않아요.');
      return send(res, 200, { ok: true });
    }
    if (action === 'resolve' && req.method === 'POST') {

      const body = await readBody(req);
      if (typeof body.resolved !== 'boolean') return fail(res, 400, '변경할 상태를 확인해 주세요.');
      if (!await verifyPassword(String(body.password || ''), post)) return fail(res, 403, '비밀번호가 맞지 않아요.');
      await replacePost(id, { ...post, resolved: body.resolved, updatedAt: new Date().toISOString() });
      return send(res, 200, { posts: (await getPosts()).map(publicPost) });
    }
    if (action === 'comments' && req.method === 'POST' && !commentId) {

      const input = validateComment(await readBody(req));
      const passwordFields = await hashPassword(input.password);
      const { password, ...commentFields } = input;
      const created = { id: cryptoRandomId(), ...commentFields, ...passwordFields, createdAt: new Date().toISOString() };
      const comments = (await appendComment(id, created)).map(publicComment);
      return send(res, 201, { comments });
    }
    if (action === 'comments' && commentId) {
      const comment = await findComment(id, commentId);
      if (!comment) return fail(res, 404, '댓글을 찾을 수 없어요.');
      const body = await readBody(req);
      const credentials = validateCommentCredentials(body);
      const passwordValid = await verifyPassword(credentials.password, comment);
      if (!passwordValid || credentials.nickname !== comment.nickname) return fail(res, 403, '닉네임 또는 비밀번호가 맞지 않아요.');
      if (req.method === 'PUT') {
        const input = validateComment(body);
        const updated = { ...comment, content: input.content, updatedAt: new Date().toISOString() };
        return send(res, 200, { comments: (await replaceComment(id, updated)).map(publicComment) });
      }
      if (req.method === 'DELETE') {
        return send(res, 200, { comments: (await removeComment(id, commentId)).map(publicComment) });
      }
    }
    if (!action && req.method === 'PUT') {
      const body = await readBody(req);
      if (!await verifyPassword(String(body.password || ''), post)) return fail(res, 403, '비밀번호가 맞지 않아요.');
      const input = validatePost(body);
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
      return send(res, 200, { posts: (await getPosts()).map(publicPost) });
    }
    if (!action && req.method === 'DELETE') {
      const body = await readBody(req);
      if (!await verifyPassword(String(body.password || ''), post)) return fail(res, 403, '비밀번호가 맞지 않아요.');
      return send(res, 200, { posts: (await removePost(id)).map(publicPost) });
    }
  }

  if (pathname.startsWith('/api/')) return fail(res, 404, '요청한 경로를 찾을 수 없어요.');
  if (req.method !== 'GET') { res.writeHead(405).end('Method not allowed'); return; }
  serveStatic(res, pathname);
}

function cryptoRandomId() { return crypto.randomUUID(); }

const server = http.createServer((req, res) => {
  route(req, res).catch(error => {
    if (!res.headersSent && !res.destroyed) fail(res, error.status || 500, error.status ? error.message : '서버에서 처리 중 문제가 생겼어요.');
    else res.destroy();
  });
});

server.listen(PORT, '0.0.0.0', () => console.log(`중일분실물DB is running at http://localhost:${PORT}`));
