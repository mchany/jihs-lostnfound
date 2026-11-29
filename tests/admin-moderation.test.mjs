import test from 'node:test';
import assert from 'node:assert/strict';
import { timingSafeEqual, webcrypto } from 'node:crypto';
import { memoryD1, memoryAdminD1 } from './d1.mjs';
import { getAdminConfig, issueAdminSession } from '../functions/_shared/admin.js';
import { onRequest as postRoute } from '../functions/api/admin/posts/[[path]].js';
import { onRequest as listRoute } from '../functions/api/admin/posts/index.js';
import { onRequest as commentRoute } from '../functions/api/admin/comments/[[path]].js';
import { onRequest as imageRoute } from '../functions/api/admin/uploads/[filename].js';
import { onRequest as authRoute } from '../functions/api/admin/[[path]].js';
import { onRequest as publicRoute } from '../functions/api/[[path]].js';
import { onRequestGet as publicImage } from '../functions/uploads/[filename].js';
import { passwordCookie } from './password-identity-fixture.mjs';

// The only TOTP key used by tests is the public RFC 6238 SHA-1 vector.
const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const TOKEN_FIXTURE = 'unit-test-placeholder-token-not-a-credential';
const SESSION_FIXTURE = 'unit-test-placeholder-session-not-a-credential';
const NOW = Date.parse('2026-10-25T07:00:00.000Z');
const WEEK = 7 * 86400000;
const SAMPLE_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aGxkAAAAASUVORK5CYII=';
const MISSING_ID = '00000000-0000-4000-8000-000000000000';
Object.defineProperty(webcrypto.subtle, 'timingSafeEqual', {
  configurable: true, value: (a, b) => timingSafeEqual(Buffer.from(a), Buffer.from(b))
});

async function fixture(t) {
  t.mock.method(Date, 'now', () => NOW);
  const DB = memoryD1(true, false);
  const ADMIN_DB = memoryAdminD1();
  const objects = new Map();
  const ids = new Set();
  const env = { DB, ADMIN_DB, ADMIN_TOKEN: TOKEN_FIXTURE, ADMIN_SESSION_SECRET: SESSION_FIXTURE,
    ADMIN_TOTP_SECRET: RFC_SECRET,
    PASSWORD_PEPPER: 'public-api-unit-test-fixture-not-a-real-secret', TURNSTILE_SECRET_KEY: 'test-only',
    IMAGES: {
      async put(key, bytes, options) { objects.set(key, { bytes: new Uint8Array(bytes), metadata: options?.httpMetadata || {} }); },
      async get(key) {
        const stored = objects.get(key);
        if (!stored) return null;
        return { body: new Uint8Array(stored.bytes), httpEtag: '"test-etag"', writeHttpMetadata(headers) {
          headers.set('Content-Type', stored.metadata.contentType || 'image/png');
          headers.set('Cache-Control', 'public, max-age=31536000, immutable');
          headers.set('Expires', 'Wed, 31 Dec 2036 00:00:00 GMT');
        } };
      },
      async delete(key) { objects.delete(key); }
    } };
  t.mock.method(globalThis, 'fetch', async (_url, options) => Response.json({ success: true,
    action: ({ 'test-only': 'post_create', 'test-comment-create': 'comment_create', 'test-comment-update': 'comment_update', 'test-post-update': 'post_update' })[JSON.parse(options.body).response],
    hostname: 'test.invalid' }));
  const config = getAdminConfig(env);
  const session = await issueAdminSession(config, NOW);
  const unauthorized = await issueAdminSession(config, NOW - 900000);
  const makeRequest = (path, { method = 'GET', body, headers = {}, token = session.token } = {}) => new Request(`https://test.invalid${path}`, {
    method, headers: { Origin: 'https://test.invalid', ...(token !== null ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  function adminHandler(path) {
    const pathname = new URL(path, 'https://test.invalid').pathname;
    if (pathname === '/api/admin/posts' || pathname === '/api/admin/posts/') return listRoute;
    if (pathname.startsWith('/api/admin/posts/')) return postRoute;
    if (pathname.startsWith('/api/admin/comments/')) return commentRoute;
    if (/^\/api\/admin\/uploads\/[^/]+$/.test(pathname)) return imageRoute;
    return authRoute;
  }
  async function admin(path, options) {
    const response = await adminHandler(path)({ env, request: makeRequest(path, options) });
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), null);
    return response;
  }
  const cookie = await passwordCookie('https://test.invalid', env);
  const pub = (path, method = 'GET', body) => publicRoute({ env, request: makeRequest(path, { method, body, token: null, headers: { Cookie: cookie } }) });
  const photo = filename => publicImage({ env, params: { filename } });
  async function create(extra = {}) {
    const input = { type: 'lost', item: '[TEST]item', nickname: '[TEST]admin', location: '[TEST]location',
      eventDate: '2026-10-25', simpleDescription: '[TEST]description', detailedDescription: '[TEST]detail',
      password: 'test-password', turnstileToken: 'test-only', photo: `data:image/png;base64,${SAMPLE_PNG}`, ...extra };
    const result = await pub('/api/posts', 'POST', input);
    assert.equal(result.status, 201);
    const { posts } = await result.json();
    const post = posts.find(post => !ids.has(post.id));
    assert.ok(post && post.item.startsWith('[TEST]') && post.nickname.startsWith('[TEST]'));
    ids.add(post.id);
    return post;
  }
  async function addComment(postId, suffix = '') {
    const response = await pub(`/api/posts/${postId}/comments`, 'POST', {
      nickname: '[TEST]commenter', content: `[TEST]comment${suffix}`, password: 'test-password', turnstileToken: 'test-comment-create'
    });
    assert.equal(response.status, 201);
    return (await response.json()).comments.at(-1);
  }
  function seed(index, extra = {}) {
    const id = crypto.randomUUID();
    const data = { id, type: 'lost', item: `[TEST]item-${index}`, nickname: '[TEST]admin', location: '[TEST]location',
      simple_description: '[TEST]description', password_salt: 'test-only', password_hash: 'test-only',
      created_at: '2026-10-25T00:00:00.000Z', updated_at: '2026-10-25T00:00:00.000Z', ...extra };
    DB.sqlite.prepare(`INSERT INTO posts (${Object.keys(data).join(',')}) VALUES (${Object.keys(data).map(() => '?').join(',')})`).run(...Object.values(data));
    ids.add(id);
    return id;
  }
  t.after(async () => {
    for (const id of ids) {
      const row = DB.sqlite.prepare('SELECT photo FROM posts WHERE id = ?').get(id);
      DB.sqlite.prepare('DELETE FROM posts WHERE id = ?').run(id);
      if (row?.photo) await env.IMAGES.delete(row.photo.slice('/uploads/'.length));
    }
    // All remaining objects are exact local keys owned by this isolated fixture.
    for (const key of objects.keys()) await env.IMAGES.delete(key);
    assert.equal(DB.sqlite.prepare('SELECT COUNT(*) AS n FROM posts').get().n, 0);
    assert.equal(DB.sqlite.prepare('SELECT COUNT(*) AS n FROM post_comments').get().n, 0);
    assert.equal(objects.size, 0);
    DB.sqlite.close(); ADMIN_DB.sqlite.close();
  });
  return { env, DB, ADMIN_DB, objects, ids, config, session, expired: unauthorized.token, admin, pub, photo, create, addComment, seed };
}
function noSecrets(value) {
  const text = JSON.stringify(value);
  for (const secret of [RFC_SECRET, TOKEN_FIXTURE, SESSION_FIXTURE, 'password_salt', 'password_hash', 'passwordSalt', 'passwordHash', '"token"']) {
    assert.ok(!text.includes(secret), 'Admin response must contain no credentials');
  }
}

test('new entrypoints import from the intended module and all routes require a session', async t => {
  const f = await fixture(t);
  const routes = [
    ['/api/admin/posts', 'GET'], [`/api/admin/posts/${MISSING_ID}`, 'GET'],
    [`/api/admin/posts/${MISSING_ID}/hide`, 'POST'], [`/api/admin/posts/${MISSING_ID}/unhide`, 'POST'],
    [`/api/admin/posts/${MISSING_ID}`, 'DELETE'], [`/api/admin/comments/${MISSING_ID}/hide`, 'POST'],
    [`/api/admin/comments/${MISSING_ID}/unhide`, 'POST'], [`/api/admin/comments/${MISSING_ID}`, 'DELETE'],
    ['/api/admin/uploads/abcd.png', 'GET'], ['/api/admin/session', 'GET']
  ];
  for (const token of [null, f.expired, `${f.session.token.slice(0, -4)}aaaa`, TOKEN_FIXTURE]) {
    for (const [path, method] of routes) {
      const response = await f.admin(path, { method, token });
      assert.equal(response.status, 401);
      noSecrets(await response.json());
    }
  }
});

test('hide/restore protects public post, its comments and uncached photo; admin still reads photo', async t => {
  const f = await fixture(t);
  const post = await f.create();
  const comment = await f.addComment(post.id);
  const filename = post.photo.slice('/uploads/'.length);
  assert.equal((await f.photo(filename)).status, 200);
  const hidden = await f.admin(`/api/admin/posts/${post.id}/hide`, { method: 'POST' });
  assert.equal(hidden.status, 200);
  const firstHiddenAt = f.DB.sqlite.prepare('SELECT hidden_at FROM posts WHERE id = ?').get(post.id).hidden_at;
  Date.now.mock.mockImplementation(() => NOW + 5000);
  assert.equal((await f.admin(`/api/admin/posts/${post.id}/hide`, { method: 'POST' })).status, 200);
  assert.equal(f.DB.sqlite.prepare('SELECT hidden_at FROM posts WHERE id = ?').get(post.id).hidden_at, firstHiddenAt);
  assert.equal((await f.pub('/api/posts').then(r => r.json())).posts.length, 0);
  for (const [path, method, body] of [
    [`/api/posts/${post.id}`, 'GET'], [`/api/posts/${post.id}/verify`, 'POST', { password: 'test-password' }],
    [`/api/posts/${post.id}/comments`, 'POST', { nickname: '[TEST]commenter', content: '[TEST]blocked', password: 'test-password' }],
    [`/api/posts/${post.id}`, 'PUT', {}], [`/api/posts/${post.id}`, 'DELETE', {}],
    [`/api/posts/${post.id}/comments/${comment.id}`, 'PUT', {}]
  ]) {
    const response = await f.pub(path, method, body);
    assert.equal(response.status, 404);
    assert.equal((await response.json()).error, '게시물을 찾을 수 없어요.');
  }
  assert.equal((await f.photo(filename)).status, 404);
  const image = await f.admin(`/api/admin/uploads/${filename}`);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('Expires'), null);
  assert.equal(Buffer.from(await image.arrayBuffer()).toString('base64'), SAMPLE_PNG);
  const detail = await f.admin(`/api/admin/posts/${post.id}`).then(r => r.json());
  noSecrets(detail);
  assert.equal(detail.post.hidden, true);
  assert.equal(detail.post.comments.length, 1);
  assert.equal(detail.post.deletableAfter, new Date(NOW + WEEK).toISOString());
  assert.equal((await f.admin(`/api/admin/posts/${post.id}/unhide`, { method: 'POST' })).status, 200);
  assert.equal((await f.admin(`/api/admin/posts/${post.id}/unhide`, { method: 'POST' })).status, 200);
  assert.equal(f.DB.sqlite.prepare('SELECT hidden_at FROM posts WHERE id = ?').get(post.id).hidden_at, null);
  assert.equal((await f.pub('/api/posts').then(r => r.json())).posts.length, 1);
  assert.equal((await f.pub(`/api/posts/${post.id}`)).status, 200);
  assert.equal((await f.photo(filename)).status, 200);
});

test('hidden comments leave all public counts and response lists and return on restore', async t => {
  const f = await fixture(t);
  const post = await f.create();
  const hiddenComment = await f.addComment(post.id, 'hidden');
  assert.equal((await f.admin(`/api/admin/comments/${hiddenComment.id}/hide`, { method: 'POST' })).status, 200);
  let list = await f.pub('/api/posts').then(r => r.json());
  assert.equal(list.posts[0].commentCount, 0);
  let detail = await f.pub(`/api/posts/${post.id}`).then(r => r.json());
  assert.equal(detail.post.commentCount, 0);
  assert.equal(detail.post.comments.length, 0);
  const visibleComment = await f.addComment(post.id, 'visible');
  assert.notEqual(visibleComment.id, hiddenComment.id);
  let response = await f.pub(`/api/posts/${post.id}/comments/${hiddenComment.id}`, 'PUT', {
    nickname: '[TEST]commenter', content: '[TEST]edited', password: 'test-password'
  });
  assert.equal(response.status, 404);
  response = await f.pub(`/api/posts/${post.id}/comments/${visibleComment.id}`, 'PUT', {
    nickname: '[TEST]commenter', content: '[TEST]edited', password: 'test-password', turnstileToken: 'test-comment-update'
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).comments.length, 1);
  response = await f.pub(`/api/posts/${post.id}/comments/${visibleComment.id}`, 'DELETE', {
    nickname: '[TEST]commenter', password: 'test-password'
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).comments.length, 0);
  const admin = await f.admin(`/api/admin/posts/${post.id}`).then(r => r.json());
  assert.equal(admin.post.comments.length, 1);
  assert.equal(admin.post.comments[0].hidden, true);
  noSecrets(admin);
  assert.equal((await f.admin(`/api/admin/comments/${hiddenComment.id}/unhide`, { method: 'POST' })).status, 200);
  list = await f.pub('/api/posts').then(r => r.json());
  detail = await f.pub(`/api/posts/${post.id}`).then(r => r.json());
  assert.equal(list.posts[0].commentCount, 1);
  assert.equal(detail.post.comments.length, 1);
  assert.ok(!('hidden' in detail.post.comments[0]));
});

test('post deletion enforces seven days, force audits, CASCADE and database-before-R2 ordering', async t => {
  const f = await fixture(t);
  const post = await f.create();
  await f.addComment(post.id);
  assert.equal((await f.admin(`/api/admin/posts/${post.id}`, { method: 'DELETE' })).status, 409);
  await f.admin(`/api/admin/posts/${post.id}/hide`, { method: 'POST' });
  let response = await f.admin(`/api/admin/posts/${post.id}`, { method: 'DELETE' });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, '숨김 후 7일이 지나야 영구 삭제할 수 있어요.');
  const originalDelete = f.env.IMAGES.delete;
  t.mock.method(f.env.IMAGES, 'delete', async key => {
    assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM posts WHERE id = ?').get(post.id).n, 0);
    assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM post_comments WHERE post_id = ?').get(post.id).n, 0);
    await originalDelete(key);
  });
  response = await f.admin(`/api/admin/posts/${post.id}?force=1`, { method: 'DELETE' });
  assert.equal(response.status, 200);
  assert.equal(f.objects.size, 0);
  const audits = f.ADMIN_DB.sqlite.prepare('SELECT action FROM admin_actions WHERE target_id = ?').all(post.id);
  assert.equal(audits.at(-1).action, 'force_delete');
  noSecrets(audits);
});

test('seven-day boundary succeeds for post and comment; visible items need force', async t => {
  const f = await fixture(t);
  const post = await f.create();
  const comment = await f.addComment(post.id);
  assert.equal((await f.admin(`/api/admin/comments/${comment.id}`, { method: 'DELETE' })).status, 409);
  await f.admin(`/api/admin/comments/${comment.id}/hide`, { method: 'POST' });
  assert.equal((await f.admin(`/api/admin/comments/${comment.id}`, { method: 'DELETE' })).status, 409);
  // Only this exact local TEST comment's hidden_at is adjusted.
  f.DB.sqlite.prepare('UPDATE post_comments SET hidden_at = ? WHERE id = ?').run(new Date(NOW - WEEK).toISOString(), comment.id);
  assert.equal((await f.admin(`/api/admin/comments/${comment.id}`, { method: 'DELETE' })).status, 200);
  const second = await f.addComment(post.id, 'force');
  assert.equal((await f.admin(`/api/admin/comments/${second.id}?force=1`, { method: 'DELETE' })).status, 200);
  const commentAudit = f.ADMIN_DB.sqlite.prepare('SELECT action, target_type FROM admin_actions WHERE target_id = ? ORDER BY rowid DESC LIMIT 1').get(second.id);
  assert.equal(commentAudit.action, 'force_delete');
  assert.equal(commentAudit.target_type, 'comment');
  await f.admin(`/api/admin/posts/${post.id}/hide`, { method: 'POST' });
  f.DB.sqlite.prepare('UPDATE posts SET hidden_at = ? WHERE id = ?').run(new Date(NOW - WEEK + 1).toISOString(), post.id);
  assert.equal((await f.admin(`/api/admin/posts/${post.id}`, { method: 'DELETE' })).status, 409);
  f.DB.sqlite.prepare('UPDATE posts SET hidden_at = ? WHERE id = ?').run(new Date(NOW - WEEK).toISOString(), post.id);
  assert.equal((await f.admin(`/api/admin/posts/${post.id}`, { method: 'DELETE' })).status, 200);
  assert.equal(f.objects.size, 0);
  assert.equal(f.ADMIN_DB.sqlite.prepare('SELECT action FROM admin_actions WHERE target_id = ? ORDER BY rowid DESC LIMIT 1').get(post.id).action, 'delete');
});

test('admin search escapes LIKE wildcards/backslash and pagination is stable for tied timestamps', async t => {
  const f = await fixture(t);
  for (let i = 0; i < 55; i++) f.seed(i, { hidden: i % 2 });
  const literalId = f.seed('literal', { item: '[TEST]literal%_\\needle' });
  f.seed('near-match', { item: '[TEST]literal-any-match' });
  f.seed('nickname', { nickname: '[TEST]needle-nickname' });
  f.seed('location', { location: '[TEST]needle-location' });
  const found = await f.admin('/api/admin/posts?q=' + encodeURIComponent('%_\\')).then(r => r.json());
  assert.equal(found.posts.length, 1);
  assert.equal(found.posts[0].id, literalId);
  assert.equal((await f.admin('/api/admin/posts?q=needle-nickname').then(r => r.json())).posts.length, 1);
  assert.equal((await f.admin('/api/admin/posts?q=needle-location').then(r => r.json())).posts.length, 1);
  assert.equal((await f.admin('/api/admin/posts?q=' + encodeURIComponent("' OR 1=1 --")).then(r => r.json())).posts.length, 0);
  const visible = await f.admin('/api/admin/posts?status=visible&limit=999').then(r => r.json());
  assert.ok(visible.posts.every(post => post.hidden === false));
  const hidden = await f.admin('/api/admin/posts?status=hidden&limit=999').then(r => r.json());
  assert.ok(hidden.posts.every(post => post.hidden === true));
  const max = await f.admin('/api/admin/posts?limit=999').then(r => r.json());
  assert.equal(max.posts.length, 50);
  let cursor = null;
  const seen = [];
  do {
    const page = await f.admin('/api/admin/posts' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : '')).then(r => r.json());
    assert.ok(page.posts.length <= 20);
    noSecrets(page);
    seen.push(...page.posts.map(post => post.id));
    cursor = page.nextCursor;
  } while (cursor);
  assert.equal(seen.length, f.ids.size);
  assert.equal(new Set(seen).size, f.ids.size);
  const expected = f.DB.sqlite.prepare('SELECT id FROM posts ORDER BY created_at DESC, id DESC').all().map(row => row.id);
  assert.deepEqual(seen, expected);
});

test('invalid IDs/query/filenames return 400, missing resources 404, cross-origin mutations 403', async t => {
  const f = await fixture(t);
  const post = await f.create();
  for (const path of ['/api/admin/posts/invalid', '/api/admin/comments/invalid/hide', '/api/admin/posts?status=invalid',
    '/api/admin/posts?limit=0', '/api/admin/posts?limit=1.2', '/api/admin/posts?cursor=garbage',
    '/api/admin/posts?q=' + 'a'.repeat(201), '/api/admin/uploads/anything.svg', '/api/admin/uploads/aa%2Fbb.png']) {
    assert.equal((await f.admin(path, { method: path.endsWith('/hide') ? 'POST' : 'GET' })).status, 400);
  }
  for (const [path, method] of [[`/api/admin/posts/${MISSING_ID}`, 'GET'], [`/api/admin/posts/${MISSING_ID}/hide`, 'POST'],
    [`/api/admin/comments/${MISSING_ID}/unhide`, 'POST'], [`/api/admin/comments/${MISSING_ID}`, 'DELETE'],
    ['/api/admin/uploads/abcd.png', 'GET']]) {
    assert.equal((await f.admin(path, { method })).status, 404);
  }
  for (const [path, method] of [[`/api/admin/posts/${post.id}/hide`, 'POST'], [`/api/admin/posts/${post.id}?force=1`, 'DELETE']]) {
    for (const headers of [{ Origin: 'https://other.invalid' }, { 'Sec-Fetch-Site': 'cross-site' }]) {
      assert.equal((await f.admin(path, { method, headers })).status, 403);
    }
  }
});

test('unreferenced photos are private and remain available for moderator review', async t => {
  const f = await fixture(t);
  await f.env.IMAGES.put('ABCDEF.PNG', new Uint8Array([1]), { httpMetadata: { contentType: 'image/png' } });
  const response = await f.photo('ABCDEF.PNG');
  assert.equal(response.status, 404);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal((await f.admin('/api/admin/uploads/ABCDEF.PNG')).status, 200);
});

test('audit intent failure blocks visibility/deletion changes while R2 failures stay successful', async t => {
  const f = await fixture(t);
  const post = await f.create();
  const logs = [];
  t.mock.method(console, 'error', error => logs.push(String(error)));
  f.ADMIN_DB.sqlite.exec("CREATE TRIGGER test_audit_failure BEFORE INSERT ON admin_actions BEGIN SELECT RAISE(ABORT, 'test audit error'); END");
  assert.equal((await f.admin(`/api/admin/posts/${post.id}/hide`, { method: 'POST' })).status, 500);
  assert.equal(f.DB.sqlite.prepare('SELECT hidden FROM posts WHERE id = ?').get(post.id).hidden, 0);
  assert.equal((await f.admin(`/api/admin/posts/${post.id}?force=1`, { method: 'DELETE' })).status, 500);
  assert.equal(f.objects.size, 1);
  assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM posts WHERE id = ?').get(post.id).n, 1);
  f.ADMIN_DB.sqlite.exec('DROP TRIGGER test_audit_failure');
  const originalDelete = f.env.IMAGES.delete;
  const failedDelete = t.mock.method(f.env.IMAGES, 'delete', async () => { throw new Error(TOKEN_FIXTURE); });
  const response = await f.admin(`/api/admin/posts/${post.id}?force=1`, { method: 'DELETE' });
  assert.equal(response.status, 200);
  noSecrets(await response.json());
  assert.equal(logs.length, 3);
  noSecrets(logs);
  assert.equal(f.DB.sqlite.prepare('SELECT photo FROM photo_cleanup_queue').get().photo, post.photo);
  failedDelete.mock.restore();
  for (const key of f.objects.keys()) await originalDelete(key);
});

test('a concurrent restore between eligibility read and DELETE cannot bypass the grace period', async t => {
  const f = await fixture(t);
  const post = await f.create();
  await f.admin(`/api/admin/posts/${post.id}/hide`, { method: 'POST' });
  f.DB.sqlite.prepare('UPDATE posts SET hidden_at = ? WHERE id = ?').run(new Date(NOW - WEEK).toISOString(), post.id);
  const prepare = f.DB.prepare;
  let restored = false;
  t.mock.method(f.DB, 'prepare', sql => {
    const statement = prepare(sql);
    if (sql.startsWith('DELETE FROM posts')) {
      const run = statement.run;
      statement.run = async function() {
        if (!restored) {
          restored = true;
          f.DB.sqlite.prepare('UPDATE posts SET hidden = ?, hidden_at = ? WHERE id = ?').run(0, null, post.id);
        }
        return run.call(statement);
      };
    }
    return statement;
  });
  assert.equal((await f.admin(`/api/admin/posts/${post.id}`, { method: 'DELETE' })).status, 409);
  assert.equal(f.objects.size, 1);
  assert.equal(f.ADMIN_DB.sqlite.prepare('SELECT COUNT(*) AS n FROM admin_actions WHERE action = ? AND target_id = ?').get('delete', post.id).n, 1);
  assert.equal(f.ADMIN_DB.sqlite.prepare('SELECT status FROM admin_actions WHERE action = ? AND target_id = ?').get('delete', post.id).status, 'failed');
});

test('visible public post/comment CRUD, password errors and Turnstile failure keep their contracts', async t => {
  const f = await fixture(t);
  const post = await f.create();
  const before = await f.pub('/api/posts').then(r => r.json());
  assert.deepEqual(Object.keys(before.posts[0]).sort(), ['id', 'type', 'item', 'location', 'storage', 'eventDate', 'eventTime',
    'simpleDescription', 'nickname', 'photo', 'resolved', 'commentCount', 'createdAt', 'updatedAt'].sort());
  assert.equal((await f.pub(`/api/posts/${post.id}/verify`, 'POST', { password: 'wrong' })).status, 403);
  assert.equal((await f.pub(`/api/posts/${post.id}/verify`, 'POST', { password: 'test-password' })).status, 200);
  const updated = await f.pub(`/api/posts/${post.id}`, 'PUT', {
    type: 'lost', item: '[TEST]updated', location: '[TEST]location', nickname: '[TEST]admin',
    eventDate: '2026-10-25', simpleDescription: '[TEST]updated', photo: post.photo, password: 'test-password', turnstileToken: 'test-post-update'
  });
  assert.equal(updated.status, 200);
  assert.equal((await updated.json()).posts[0].item, '[TEST]updated');
  const comment = await f.addComment(post.id);
  const commentUpdate = await f.pub(`/api/posts/${post.id}/comments/${comment.id}`, 'PUT', {
    nickname: '[TEST]commenter', content: '[TEST]updated', password: 'test-password', turnstileToken: 'test-comment-update'
  });
  assert.equal(commentUpdate.status, 200);
  assert.equal((await commentUpdate.json()).comments[0].content, '[TEST]updated');
  assert.equal((await f.pub(`/api/posts/${post.id}/comments/${comment.id}`, 'DELETE', {
    nickname: '[TEST]commenter', password: 'test-password'
  })).status, 200);
  t.mock.method(globalThis, 'fetch', async () => Response.json({ success: false }));
  const failed = await f.pub('/api/posts', 'POST', {
    type: 'lost', item: '[TEST]blocked', location: '[TEST]location', nickname: '[TEST]admin',
    eventDate: '2026-10-25', simpleDescription: '[TEST]blocked', password: 'test-password', turnstileToken: 'test-only'
  });
  assert.equal(failed.status, 403);
  assert.equal((await failed.json()).error, '자동 등록 확인에 실패했어요. 다시 인증해 주세요.');
  assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM posts').get().n, 1);
  assert.equal((await f.pub(`/api/posts/${post.id}`, 'DELETE', { password: 'test-password' })).status, 200);
  assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM posts').get().n, 0);
  assert.equal(f.objects.size, 0);
});

test('missing/invalid/future hidden timestamps fail closed and force remains explicit', async t => {
  const f = await fixture(t);
  const id = f.seed('invalid-time', { hidden: 1 });
  for (const hiddenAt of [null, 'invalid-date', new Date(NOW + WEEK).toISOString()]) {
    f.DB.sqlite.prepare('UPDATE posts SET hidden_at = ? WHERE id = ?').run(hiddenAt, id);
    for (const suffix of ['', '?force=true', '?force=0']) {
      assert.equal((await f.admin(`/api/admin/posts/${id}${suffix}`, { method: 'DELETE' })).status, 409);
    }
  }
  assert.equal((await f.admin(`/api/admin/posts/${id}?force=1`, { method: 'DELETE' })).status, 200);
});

test('ADMIN_DB missing disables every admin route while the public API continues unchanged', async t => {
  const f = await fixture(t);
  await f.create();
  t.mock.method(console, 'error', () => {});
  delete f.env.ADMIN_DB;
  const routes = [
    ['/api/admin/login', 'POST'], ['/api/admin/session', 'GET'], ['/api/admin/posts', 'GET'],
    [`/api/admin/posts/${MISSING_ID}`, 'GET'], [`/api/admin/posts/${MISSING_ID}`, 'DELETE'],
    [`/api/admin/posts/${MISSING_ID}/hide`, 'POST'], [`/api/admin/posts/${MISSING_ID}/unhide`, 'POST'],
    [`/api/admin/comments/${MISSING_ID}`, 'DELETE'], [`/api/admin/comments/${MISSING_ID}/hide`, 'POST'],
    [`/api/admin/comments/${MISSING_ID}/unhide`, 'POST'], ['/api/admin/uploads/abcd.png', 'GET']
  ];
  for (const [path,method] of routes) {
    const response = await f.admin(path,{method});
    assert.equal(response.status,503);
    assert.equal((await response.json()).error,'관리자 기능이 설정되지 않았어요.');
  }
  assert.equal((await f.pub('/api/posts')).status,200);
  assert.equal(f.ADMIN_DB.sqlite.prepare('SELECT COUNT(*) AS n FROM admin_actions').get().n,0);
});

test('delete intent commits pending before the content DELETE and completes ok in the other database', async t => {
  const f = await fixture(t);
  const post = await f.create();
  const prepare = f.DB.prepare;
  let observedPending = false;
  t.mock.method(f.DB,'prepare',sql=>{
    assert.ok(!/admin_actions|admin_totp_state|admin_rate_limits/.test(sql));
    const statement=prepare(sql);
    if(sql.startsWith('DELETE FROM posts')){
      const run=statement.run;
      statement.run=async function(){
        const audit=f.ADMIN_DB.sqlite.prepare('SELECT status FROM admin_actions WHERE target_id = ?').get(post.id);
        assert.equal(audit.status,'pending'); observedPending=true;
        return run.call(statement);
      };
    }
    return statement;
  });
  const response=await f.admin(`/api/admin/posts/${post.id}?force=1`,{method:'DELETE'});
  assert.equal(response.status,200); assert.equal(observedPending,true);
  assert.equal(f.ADMIN_DB.sqlite.prepare('SELECT status FROM admin_actions WHERE target_id = ?').get(post.id).status,'ok');
  assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM posts WHERE id = ?').get(post.id).n,0);
  assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM rate_limits').get().n,0);
  const names=f.DB.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map(r=>r.name);
  assert.ok(!names.includes('admin_actions')&&!names.includes('admin_totp_state')&&!names.includes('admin_rate_limits'));
});

test('a failed content deletion leaves a committed failed audit and keeps the post and image', async t => {
  const f=await fixture(t); const post=await f.create();
  t.mock.method(console,'error',()=>{});
  f.DB.sqlite.exec("CREATE TRIGGER test_delete_failure BEFORE DELETE ON posts BEGIN SELECT RAISE(ABORT, 'test deletion failure'); END");
  try{
    assert.equal((await f.admin(`/api/admin/posts/${post.id}?force=1`,{method:'DELETE'})).status,500);
    assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM posts WHERE id = ?').get(post.id).n,1);
    assert.equal(f.ADMIN_DB.sqlite.prepare('SELECT status FROM admin_actions WHERE target_id = ?').get(post.id).status,'failed');
    assert.equal(f.objects.size,1);
  } finally {f.DB.sqlite.exec('DROP TRIGGER test_delete_failure');}
});

test('final audit status failure cannot undo content deletion and leaves pending for reconciliation', async t=>{
  const f=await fixture(t); const post=await f.create();
  const logs=[];t.mock.method(console,'error',error=>logs.push(String(error)));
  f.ADMIN_DB.sqlite.exec("CREATE TRIGGER test_status_failure BEFORE UPDATE OF status ON admin_actions WHEN NEW.status = 'ok' BEGIN SELECT RAISE(ABORT, 'test status failure'); END");
  assert.equal((await f.admin(`/api/admin/posts/${post.id}?force=1`,{method:'DELETE'})).status,200);
  assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM posts WHERE id = ?').get(post.id).n,0);
  assert.equal(f.ADMIN_DB.sqlite.prepare('SELECT status FROM admin_actions WHERE target_id = ?').get(post.id).status,'pending');
  assert.equal(logs.length,1); noSecrets(logs);
});

test('both hide and restore leave content unchanged if the audit intent cannot be inserted', async t=>{
  const f=await fixture(t);const post=await f.create();
  const logs=[];t.mock.method(console,'error',error=>logs.push(String(error)));
  f.ADMIN_DB.sqlite.exec("CREATE TRIGGER test_audit_failure BEFORE INSERT ON admin_actions BEGIN SELECT RAISE(ABORT, 'test audit failure'); END");
  assert.equal((await f.admin(`/api/admin/posts/${post.id}/hide`,{method:'POST'})).status,500);
  assert.equal((await f.admin(`/api/admin/posts/${post.id}/unhide`,{method:'POST'})).status,500);
  assert.equal(f.DB.sqlite.prepare('SELECT hidden FROM posts WHERE id = ?').get(post.id).hidden,0);
  assert.equal(f.ADMIN_DB.sqlite.prepare('SELECT COUNT(*) AS n FROM admin_actions').get().n,0);
  assert.equal(logs.length,2);noSecrets(logs);
});
