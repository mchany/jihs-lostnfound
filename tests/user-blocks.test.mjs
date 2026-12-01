import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, timingSafeEqual, webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { memoryD1, memoryAdminD1 } from './d1.mjs';
import { onRequest as middleware } from '../functions/_middleware.js';
import { onRequest as publicRoute } from '../functions/api/[[path]].js';
import { handleModerationRequest } from '../functions/_shared/admin-moderation.js';
import { handleAdminRequest, issueAdminSession, getAdminConfig } from '../functions/_shared/admin.js';
import { requestAuthorToken } from '../functions/_shared/user-blocks.js';
import { passwordCookie } from './password-identity-fixture.mjs';
import { handleAnonymousIdentity, readAnonymousIdentity } from '../server/anonymous-identity.js';
import { parseSetCookie } from 'cookie';
import { formatAdminLog, formatLogTime } from '../public/js/admin-log-format.js';
import { onRequest as blockedListRoute } from '../functions/api/admin/blocks/index.js';
import { onRequest as unblockRoute } from '../functions/api/admin/blocks/[[path]].js';

const ORIGIN = 'https://blocks-test.invalid';
const SECRET = 'user-block-unit-test-fixture-not-a-real-secret';
const NOW = Date.parse('2026-10-26T03:00:00Z');
const DAY = 86400000;
const REASON = '[TEST] 반복적인 악성 게시물 작성';
const A = 'browser-a', B = 'browser-b', ADMIN = 'browser-admin';
Object.defineProperty(webcrypto.subtle, 'timingSafeEqual', {
  configurable: true, value: (a, b) => timingSafeEqual(Buffer.from(a), Buffer.from(b))
});

async function fixture(t) {
  let now = NOW;
  t.mock.method(Date, 'now', () => now);
  const env = { DB: memoryD1(true, false), ADMIN_DB: memoryAdminD1(), PASSWORD_PEPPER: SECRET,
    ADMIN_TOKEN: 'test-only-admin-token-placeholder', ADMIN_SESSION_SECRET: 'test-only-session-secret-placeholder',
    ADMIN_TOTP_SECRET: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', TURNSTILE_SECRET_KEY: 'test-only',
    IMAGES: { async put() {}, async delete() {} } };
  t.after(() => { env.DB.sqlite.close(); env.ADMIN_DB.sqlite.close(); });
  t.mock.method(globalThis, 'fetch', async (_url, options) => Response.json({ success: true,
    action: JSON.parse(options.body).response, hostname: 'blocks-test.invalid' }));
  const cookies = Object.fromEntries(await Promise.all([A, B, ADMIN].map(async name => [name, await passwordCookie(ORIGIN, env)])));
  function request(path, { method = 'GET', body, headers = {}, client = A } = {}) {
    return new Request(ORIGIN + path, { method, headers: { 'CF-Connecting-IP': '192.0.2.11', ...(cookies[client] ? { Cookie: cookies[client] } : {}),
      Origin: ORIGIN, 'Content-Type': 'application/json', ...headers },
      ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}) });
  }
  const pub = (path, options) => publicRoute({ request: request(path, options), env });
  async function admin(path, options = {}) {
    const session = await issueAdminSession(getAdminConfig(env), now);
    return handleModerationRequest(request('/api/admin/' + path, { ...options, client: ADMIN,
      headers: { Authorization: 'Bearer ' + session.token, ...options.headers } }), env);
  }
  async function logs(query = '') {
    const session = await issueAdminSession(getAdminConfig(env), now);
    return handleAdminRequest(request('/api/admin/logs' + query, { client: ADMIN,
      headers: { Authorization: 'Bearer ' + session.token } }), env);
  }
  async function create(client = A) {
    const response = await pub('/api/posts', { method: 'POST', client, body: { type: 'lost', item: '[TEST] item',
      nickname: '[TEST] same name', location: '[TEST] room', eventDate: '2026-10-26',
      simpleDescription: '[TEST] description', password: 'test-password', turnstileToken: 'post_create' } });
    assert.equal(response.status, 201);
    const posts = (await response.json()).posts;
    const ids = new Set(env.DB.sqlite.prepare('SELECT id FROM posts WHERE author_token = ?').all(await requestAuthorToken(request('/', { client }), env)).map(r => r.id));
    return posts.find(p => ids.has(p.id));
  }
  async function comment(postId, client = B) {
    const response = await pub(`/api/posts/${postId}/comments`, { method: 'POST', client,
      body: { nickname: '[TEST] commenter', content: '[TEST] content', password: 'test-password', turnstileToken: 'comment_create' } });
    assert.equal(response.status, 201);
    return (await response.json()).comments.at(-1);
  }
  async function access(path = '/', options = {}, next = async () => new Response('allowed', {
    headers: { 'Cache-Control': 'public, max-age=31536000, immutable', 'Content-Type': 'text/html' } })) {
    return middleware({ request: request(path, options), env, next });
  }
  const block = (type, id, duration, reason = REASON) => admin(`${type}/${id}/block`, { method: 'POST', body: { duration, reason } });
  return { env, request, pub, admin, logs, create, comment, access, block, cookies, token: client => requestAuthorToken(request('/', { client }), env), setNow(value) { now = value; } };
}

function noIdentity(value) {
  const text = JSON.stringify(value);
  for (const secret of [A, B, SECRET, 'author_token', 'cookie-author:v1:', '__Host-jihs-anon', 'public-password:v1:', 'password_hash']) assert.ok(!text.includes(secret), secret);
}

test('author hashes use a verified cookie with a separate namespace, independent of IP and PASSWORD_PEPPER', async t => {
  const f = await fixture(t);
  const identity = await readAnonymousIdentity(f.request('/'), f.env);
  const expected = 'cookie-author:v1:' + createHash('sha256').update(JSON.stringify(['user-block-cookie:v1', identity.id])).digest('hex');
  assert.equal(await f.token(A), expected);
  assert.notEqual(await f.token(A), await f.token(B));
  assert.equal(await requestAuthorToken(f.request('/', { headers: { 'CF-Connecting-IP': '203.0.113.1' } }), { ...f.env, PASSWORD_PEPPER: 'changed' }), expected);
});

test('creation captures the verified creator cookie digest; editing and reporting cannot replace it or expose it', async t => {
  const f = await fixture(t), post = await f.create(), comment = await f.comment(post.id);
  const postToken = await f.token(A), commentToken = await f.token(B);
  const postRow = () => f.env.DB.sqlite.prepare('SELECT * FROM posts WHERE id = ?').get(post.id);
  assert.equal(postRow().author_token, postToken);
  assert.equal(f.env.DB.sqlite.prepare('SELECT author_token FROM post_comments WHERE id = ?').get(comment.id).author_token, commentToken);
  const updated = await f.pub(`/api/posts/${post.id}`, { method: 'PUT', client: B,
    body: { type: 'lost', item: '[TEST] edited', nickname: '[TEST] renamed', location: '[TEST] room', eventDate: '2026-10-26',
      simpleDescription: '[TEST] edited', password: 'test-password', turnstileToken: 'post_update' } });
  assert.equal(updated.status, 200); assert.equal(postRow().author_token, postToken);
  assert.equal((await f.pub(`/api/posts/${post.id}/report`, { method: 'POST', client: B })).status, 201);
  const detail = await f.admin(`posts/${post.id}`).then(r => r.json());
  assert.equal(detail.post.canBlock, true); assert.equal(detail.post.comments[0].canBlock, true);
  for (const value of [post, comment, await updated.json(), detail,
    await f.pub(`/api/posts/${post.id}`).then(r => r.json()), await f.admin('posts').then(r => r.json()),
    await f.admin('reports').then(r => r.json())]) noIdentity(value);
  assert.equal((await f.block('posts', post.id, '1d')).status, 200);
  assert.equal((await f.access('/', { client: A })).status, 403);
  assert.equal((await f.access('/', { client: B })).status, 200);
});

for (const [duration, offset] of [['1d', DAY], ['7d', 7 * DAY], ['28d', 28 * DAY], ['permanent', null]]) {
  test(`${duration} stores expiration and enforces its exact boundary on all surfaces`, async t => {
    const f = await fixture(t), post = await f.create();
    const blocked = await f.block('posts', post.id, duration);
    assert.equal(blocked.status, 200);
    const expected = offset === null ? null : NOW + offset;
    assert.deepEqual(await blocked.json(), { ok: true, duration, reason: REASON, expiresAt: expected === null ? null : new Date(expected).toISOString(), blocksCurrentBrowser: false });
    const row = f.env.DB.sqlite.prepare('SELECT * FROM user_blocks').get();
    assert.equal(row.expires_at, expected); assert.equal(row.duration, duration);
    let calls = 0;
    for (const path of ['/', '/index.html', '/detail.html?id=' + post.id, '/js/app.js', '/css/admin.css', '/unknown',
      '/api/posts', '/api/config', '/api/posts/' + post.id + '/report', '/uploads/test.png', '/staff728419', '/api/admin/login', '/api/admin/posts']) {
      for (const method of ['GET', 'HEAD', 'POST', 'OPTIONS']) {
        const response = await f.access(path, { method, headers: { 'CF-Connecting-IP': '203.0.113.1', 'X-Forwarded-For': '203.0.113.2',
          'X-Report-Client': crypto.randomUUID() } }, () => { calls++; return new Response('bypass'); });
        assert.equal(response.status, 403, path);
        const text = await response.text();
        if (method === 'HEAD') assert.equal(text, ''); else assert.ok(text.length > 0);
        for (const header of ['cache-control', 'cdn-cache-control', 'cloudflare-cdn-cache-control']) assert.equal(response.headers.get(header), 'no-store');
      }
    }
    assert.equal(calls, 0);
    assert.equal((await f.access('/', { client: B })).status, 200);
    const detail = await f.admin(`posts/${post.id}`).then(r => r.json());
    assert.equal(detail.post.authorBlocked, true);
    assert.equal(detail.post.blockExpiresAt, expected === null ? null : new Date(expected).toISOString());
    f.setNow(expected === null ? NOW + 100 * DAY : expected - 1);
    assert.equal((await f.access()).status, 403);
    if (expected !== null) {
      f.setNow(expected);
      const allowed = await f.access();
      assert.equal(allowed.status, 200); assert.equal(allowed.headers.get('cache-control'), 'no-store');
      const current = await f.admin(`posts/${post.id}`).then(r => r.json());
      assert.equal(current.post.authorBlocked, false); assert.equal(current.post.blockExpiresAt, null);
    }
  });
}

test('comment blocking targets the commenter, same-cookie authors share a block and deletion never removes it', async t => {
  const f = await fixture(t), post = await f.create(), other = await f.create(B), comment = await f.comment(post.id, B);
  assert.equal((await f.block('comments', comment.id, '7d')).status, 200);
  assert.equal((await f.access('/', { client: A })).status, 200);
  assert.equal((await f.access('/', { client: B })).status, 403);
  const detail = await f.admin(`posts/${post.id}`).then(r => r.json());
  assert.equal(detail.post.authorBlocked, false); assert.equal(detail.post.comments[0].authorBlocked, true);
  assert.equal((await f.admin(`posts/${other.id}`).then(r => r.json())).post.authorBlocked, true);
  assert.equal((await f.admin(`posts/${post.id}?force=1`, { method: 'DELETE' })).status, 200);
  assert.equal((await f.access('/', { client: B })).status, 403);
  assert.equal(f.env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM user_block_events').get().n, 1);
  const logs = await f.logs('?category=content').then(r => r.json());
  const event = logs.logs.find(l => l.eventType === 'block');
  assert.equal(event.targetId, comment.id); assert.equal(event.targetText, '[TEST] commenter');
  assert.equal(event.duration, '7d'); noIdentity(logs);
  assert.match(formatAdminLog(event), /7일 차단했습니다/); assert.match(formatAdminLog(event), /KST/);
});

test('reblocking replaces the duration atomically and preserves immutable history; audit failure rolls everything back', async t => {
  const f = await fixture(t), post = await f.create();
  assert.equal((await f.block('posts', post.id, '1d')).status, 200);
  f.setNow(NOW + 1000);
  assert.equal((await f.block('posts', post.id, 'permanent')).status, 200);
  const rows = f.env.DB.sqlite.prepare('SELECT * FROM user_block_events ORDER BY created_at').all();
  assert.deepEqual(rows.map(r => r.duration), ['1d', 'permanent']);
  assert.equal(f.env.DB.sqlite.prepare('SELECT expires_at FROM user_blocks').get().expires_at, null);
  for (const sql of ['UPDATE user_block_events SET target_text = target_text', 'DELETE FROM user_block_events',
    'INSERT OR REPLACE INTO user_block_events SELECT * FROM user_block_events LIMIT 1']) assert.throws(() => f.env.DB.sqlite.exec(sql));
  t.mock.method(console, 'error', () => {});
  f.env.DB.sqlite.exec("CREATE TRIGGER test_block_audit_fail BEFORE INSERT ON user_block_events BEGIN SELECT RAISE(ABORT, 'test'); END;");
  const before = f.env.DB.sqlite.prepare('SELECT * FROM user_blocks').get();
  assert.equal((await f.block('posts', post.id, '7d', '저장에 실패한 새 사유')).status, 500);
  assert.deepEqual(f.env.DB.sqlite.prepare('SELECT * FROM user_blocks').get(), before);
  assert.equal(f.env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM user_block_events').get().n, 2);
});

test('an administrator sharing the target cookie is blocked too and the response instructs the UI to reload', async t => {
  const f = await fixture(t), post = await f.create(ADMIN);
  const response = await f.block('posts', post.id, '1d');
  assert.equal(response.status, 200); assert.equal((await response.json()).blocksCurrentBrowser, true);
  assert.equal((await f.access('/staff728419', { client: ADMIN })).status, 403);
  assert.equal((await f.access('/api/admin/posts', { client: ADMIN })).status, 403);
});

test('merged activity pagination includes each immutable block once across tied timestamps and both databases', async t => {
  const f = await fixture(t), post = await f.create();
  for (let i = 0; i < 12; i++) {
    assert.equal((await f.block('posts', post.id, i % 2 ? '1d' : '7d')).status, 200);
    f.env.ADMIN_DB.sqlite.prepare('INSERT INTO admin_audit_events VALUES (?,?,?,?,?,?,?)')
      .run(crypto.randomUUID(), 'hide', 'teacher7', 'post', post.id, '[TEST] item', new Date(NOW).toISOString());
  }
  const expected = [...f.env.DB.sqlite.prepare('SELECT id FROM user_block_events').all(),
    ...f.env.ADMIN_DB.sqlite.prepare('SELECT id FROM admin_audit_events').all()].map(r => r.id).sort().reverse();
  const ids = []; let cursor;
  do {
    const result = await f.logs('?limit=3' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '')).then(r => r.json());
    noIdentity(result); ids.push(...result.logs.map(r => r.id)); cursor = result.nextCursor;
  } while (cursor);
  assert.deepEqual(ids, expected);
  assert.equal((await f.logs('?category=auth').then(r => r.json())).logs.length, 0);
  const content = await f.logs('?category=content&limit=50').then(r => r.json());
  assert.equal(content.logs.filter(r => r.eventType === 'block').length, 12);
});

test('block mutations require admin authorization, same origin, a valid target and one allowlisted duration', async t => {
  const f = await fixture(t), post = await f.create(), path = `posts/${post.id}/block`;
  const unauthenticated = await handleModerationRequest(f.request('/api/admin/' + path, { method: 'POST', body: { duration: '1d' } }), f.env);
  assert.equal(unauthenticated.status, 401);
  const expired = await issueAdminSession(getAdminConfig(f.env), NOW - 900000);
  assert.equal((await f.admin(path, { method: 'POST', body: { duration: '1d' }, headers: { Authorization: 'Bearer ' + expired.token } })).status, 401);
  assert.equal((await f.admin(path, { method: 'POST', body: { duration: '1d' }, headers: { Origin: 'https://other.invalid' } })).status, 403);
  assert.equal((await f.admin(path)).status, 405);
  for (const body of [{}, [], null, '{', { duration: 'forever' }, { duration: 1 }, { duration: ['1d'] }, { duration: {} }, { duration: '1d', expiresAt: null },
    { duration: 'permanent', token: await f.token(B) }, { duration: 'constructor' }]) {
    assert.equal((await f.admin(path, { method: 'POST', body })).status, 400);
  }
  assert.equal((await f.admin(path, { method: 'POST', body: 'x'.repeat(4097) })).status, 413);
  assert.equal((await f.block('posts', crypto.randomUUID(), '1d')).status, 404);
  f.env.DB.sqlite.prepare('UPDATE posts SET author_token = NULL WHERE id = ?').run(post.id);
  const legacy = await f.admin('posts/' + post.id).then(r => r.json());
  assert.equal(legacy.post.canBlock, false);
  assert.equal((await f.block('posts', post.id, '1d')).status, 409);
  assert.equal(f.env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM user_blocks').get().n, 0);
});

test('middleware fails closed on secret/storage failures; allowed HEAD/static responses retain security headers', async t => {
  const f = await fixture(t);
  for (const change of [{ ANONYMOUS_ID_SECRET: 'short' }, { DB: null }]) {
    const env = { ...f.env, ...change };
    assert.equal((await middleware({ request: f.request('/'), env, next() { throw new Error('bypass'); } })).status, 503);
  }
  assert.equal((await f.access('/', { client: '' })).status, 200);
  const allowed = await f.access('/', { method: 'HEAD' }, async () => new Response('allowed', {
    headers: { 'Content-Security-Policy': "default-src 'self'", 'Cache-Control': 'public, max-age=3600' } }));
  assert.equal(allowed.status, 200); assert.equal(await allowed.text(), '');
  assert.equal(allowed.headers.get('content-security-policy'), "default-src 'self'");
  assert.equal(allowed.headers.get('cache-control'), 'no-store');
  f.env.DB.sqlite.exec('DROP TABLE user_blocks');
  assert.equal((await f.access()).status, 503);
});

test('additive migration preserves existing content, passwords, reports and counters without inventing author identities', t => {
  const db = memoryD1(false, false); t.after(() => db.sqlite.close());
  db.sqlite.exec(readFileSync(new URL('./fixtures/content-before-user-blocks.sql', import.meta.url), 'utf8'));
  const id = crypto.randomUUID();
  db.sqlite.prepare(`INSERT INTO posts (id,type,item,location,simple_description,nickname,password_salt,password_hash,created_at,updated_at)
    VALUES (?,'lost','old','here','text','nickname','salt','hash','date','date')`).run(id);
  db.sqlite.prepare("INSERT INTO post_comments (id,post_id,nickname,content,password_salt,password_hash,created_at) VALUES ('comment',?,'name','text','salt','hash','date')").run(id);
  db.sqlite.prepare("INSERT INTO content_reports (id,post_id,reporter_hash,created_at) VALUES ('report',?,'legacy-hash','date')").run(id);
  db.sqlite.exec("INSERT INTO rate_limits VALUES ('existing',3,1234)");
  const post = db.sqlite.prepare('SELECT * FROM posts').get(), comment = db.sqlite.prepare('SELECT * FROM post_comments').get();
  db.sqlite.exec(readFileSync(new URL('../cloudflare/migrations/0003_user_blocks.sql', import.meta.url), 'utf8'));
  db.sqlite.exec(readFileSync(new URL('../cloudflare/migrations/0004_cookie_user_blocks.sql', import.meta.url), 'utf8'));
  assert.deepEqual({ ...db.sqlite.prepare('SELECT * FROM posts').get() }, { ...post, author_token: null });
  assert.deepEqual({ ...db.sqlite.prepare('SELECT * FROM post_comments').get() }, { ...comment, author_token: null });
  assert.equal(db.sqlite.prepare('SELECT reporter_hash FROM content_reports').get().reporter_hash, 'legacy-hash');
  assert.equal(db.sqlite.prepare('SELECT count FROM rate_limits').get().count, 3);
  assert.equal(db.sqlite.prepare('PRAGMA foreign_key_check').all().length, 0);
});

test('invalid identity cannot consume creation Turnstile, write content or upload images; first visitors can establish cookies', async t => {
  const f = await fixture(t), post = await f.create();
  const cookie = f.cookies[A], parts = cookie.split('=')[1].split('.');
  const forged = [...parts]; forged[1] = 'A'.repeat(43);
  const expired = [...parts]; expired[2] = String(Math.floor(NOW / 1000) - 1);
  const foreign = await passwordCookie('https://foreign.invalid', f.env);
  let verifications = 0, uploads = 0;
  t.mock.method(globalThis, 'fetch', async () => { verifications++; throw new Error('must not verify'); });
  t.mock.method(f.env.IMAGES, 'put', async () => { uploads++; });
  const before = f.env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM posts').get().n;
  for (const header of ['', '__Host-jihs-anon=' + forged.join('.'), '__Host-jihs-anon=' + expired.join('.'),
    foreign, cookie + '; ' + cookie, '__Host-jihs-anon=' + parts[1]]) {
    for (const path of ['/api/posts', `/api/posts/${post.id}/comments`]) {
      const response = await f.pub(path, { method: 'POST', body: '{', headers: { Cookie: header } });
      assert.equal(response.status, 428);
      assert.equal((await response.json()).code, 'ANONYMOUS_ID_REQUIRED');
      assert.equal(response.headers.get('Set-Cookie'), null);
    }
  }
  assert.equal(verifications, 0); assert.equal(uploads, 0);
  assert.equal(f.env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM posts').get().n, before);
  assert.equal(f.env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM post_comments').get().n, 0);
  for (const headers of [{ Origin: 'https://foreign.invalid' }, { Origin: '' }, { 'Sec-Fetch-Site': 'cross-site' }]) {
    assert.equal((await f.pub('/api/posts', { method: 'POST', body: '{', headers })).status, 403);
  }
  t.mock.method(console, 'error', () => {});
  const missingKey = await publicRoute({ request: f.request('/api/posts', { method: 'POST', body: '{' }),
    env: { ...f.env, ANONYMOUS_ID_SECRET: undefined } });
  assert.equal(missingKey.status, 503);
  const first = await f.access('/api/identity', { method: 'POST', client: '' },
    () => handleAnonymousIdentity(f.request('/api/identity', { method: 'POST', client: '' }), f.env));
  assert.equal(first.status, 201); assert.ok(first.headers.get('Set-Cookie'));
});

test('renewal keeps the author and block identity; a new cookie on the same IP remains independent', async t => {
  const f = await fixture(t), post = await f.create(), original = f.cookies[A];
  const token = await f.token(A);
  f.setNow(NOW + 151 * DAY);
  const renewal = await handleAnonymousIdentity(f.request('/api/identity', { method: 'POST' }), f.env);
  assert.equal(renewal.status, 200);
  const parsed = parseSetCookie(renewal.headers.get('Set-Cookie'));
  f.cookies[A] = `${parsed.name}=${parsed.value}`;
  assert.notEqual(f.cookies[A], original); assert.equal(await f.token(A), token);
  assert.equal((await f.block('posts', post.id, 'permanent')).status, 200);
  assert.equal((await f.access('/api/identity', { method: 'POST' })).status, 403);
  assert.equal((await f.access('/', { headers: { Cookie: original, 'CF-Connecting-IP': '203.0.113.99' } })).status, 403);
  f.cookies[B] = await passwordCookie(ORIGIN, f.env);
  assert.equal((await f.access('/', { client: B })).status, 200);
});

test('cookie migration retires active HMAC blocks and preserves original author metadata and immutable audits', t => {
  const db = memoryD1(false, false); t.after(() => db.sqlite.close());
  db.sqlite.exec(readFileSync(new URL('./fixtures/content-before-user-blocks.sql', import.meta.url), 'utf8'));
  db.sqlite.exec(readFileSync(new URL('../cloudflare/migrations/0003_user_blocks.sql', import.meta.url), 'utf8'));
  const token = 'public-password:v1:network:' + 'a'.repeat(64);
  db.sqlite.prepare(`INSERT INTO posts (id,type,item,location,simple_description,nickname,password_salt,password_hash,created_at,updated_at,author_token)
    VALUES ('legacy','lost','item','here','text','author','salt','hash','date','date',?)`).run(token);
  db.sqlite.prepare(`INSERT INTO user_blocks VALUES (?,'historic-block','permanent',NULL,'teacher','post','legacy','author','date')`).run(token);
  const author = db.sqlite.prepare('SELECT * FROM posts').get(), event = db.sqlite.prepare('SELECT * FROM user_block_events').get();
  const block = db.sqlite.prepare('SELECT * FROM user_blocks').get();
  db.sqlite.exec(readFileSync(new URL('../cloudflare/migrations/0004_cookie_user_blocks.sql', import.meta.url), 'utf8'));
  assert.deepEqual(db.sqlite.prepare('SELECT * FROM retired_hmac_user_blocks').get(), block);
  assert.deepEqual(db.sqlite.prepare('SELECT * FROM user_block_events').get(), event);
  assert.deepEqual(db.sqlite.prepare('SELECT * FROM posts').get(), author);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM user_blocks').get().n, 0);
  assert.throws(() => db.sqlite.prepare('INSERT INTO user_blocks SELECT * FROM retired_hmac_user_blocks').run());
  assert.throws(() => db.sqlite.exec('DELETE FROM user_block_events'));
  db.sqlite.prepare(`INSERT INTO user_blocks VALUES (?,'cookie-block','1d',1234,'teacher','post','new','author','date')`)
    .run('cookie-author:v1:' + 'b'.repeat(64));
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM user_block_events').get().n, 2);
  assert.equal(db.sqlite.prepare('PRAGMA foreign_key_check').all().length, 0);
});

test('fresh schema matches upgraded runtime tables, indexes and triggers without an empty legacy archive', t => {
  const fresh = memoryD1(true, false), upgraded = memoryD1(false, false);
  t.after(() => { fresh.sqlite.close(); upgraded.sqlite.close(); });
  upgraded.sqlite.exec(readFileSync(new URL('./fixtures/content-before-user-blocks.sql', import.meta.url), 'utf8'));
  for (const name of ['0003_user_blocks.sql', '0004_cookie_user_blocks.sql', '0005_custom_block_periods.sql',
    '0006_moderator_review_only.sql', '0007_queue_detached_photos.sql']) {
    upgraded.sqlite.exec(readFileSync(new URL('../cloudflare/migrations/' + name, import.meta.url), 'utf8'));
  }
  const runtimeSchema = db => db.sqlite.prepare(`SELECT type,name,tbl_name,sql FROM sqlite_master
    WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND tbl_name <> 'retired_hmac_user_blocks'
    ORDER BY type,name`).all().map(row => ({ ...row, sql: row.sql.replace(/\s+/g, '').replaceAll('IFNOTEXISTS', '') }));
  assert.deepEqual(runtimeSchema(fresh), runtimeSchema(upgraded));
  assert.equal(fresh.sqlite.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'retired_hmac_user_blocks'").get().n, 0);
  assert.equal(upgraded.sqlite.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'retired_hmac_user_blocks'").get().n, 1);
  assert.equal(fresh.sqlite.prepare('PRAGMA quick_check').get().quick_check, 'ok');
  assert.deepEqual(fresh.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});

test('blocked list returns only active users with stable pagination, including deleted-source users and no cookie identifiers', async t => {
  const f = await fixture(t);
  const insert = f.env.DB.sqlite.prepare('INSERT INTO user_blocks (token,id,duration,expires_at,actor_id,target_type,target_id,target_text,created_at) VALUES (?,?,?,?,?,?,?,?,?)');
  const ids = [];
  for (let i = 0; i < 55; i++) {
    const id = crypto.randomUUID(); ids.push(id);
    insert.run('cookie-author:v1:' + i.toString(16).padStart(64, '0'), id, 'permanent', null, 'teacher7',
      i % 2 ? 'post' : 'comment', crypto.randomUUID(), '<script>nickname</script>', new Date(NOW).toISOString());
  }
  insert.run('cookie-author:v1:' + 'f'.repeat(64), crypto.randomUUID(), '1d', NOW, 'teacher7', 'post', 'deleted', 'expired', new Date(NOW).toISOString());
  const session = await issueAdminSession(getAdminConfig(f.env), NOW);
  const first = await blockedListRoute({ env: f.env, request: f.request('/api/admin/blocks?limit=3', {
    headers: { Authorization: 'Bearer ' + session.token } }) });
  assert.equal(first.status, 200); assert.equal(first.headers.get('Cache-Control'), 'no-store');
  const seen = []; let cursor;
  do {
    const body = await (await f.admin('blocks?limit=3' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''))).json();
    noIdentity(body); assert.equal(body.blocks[0].nickname, '<script>nickname</script>');
    seen.push(...body.blocks.map(row => row.id)); cursor = body.nextCursor;
  } while (cursor);
  assert.deepEqual(seen, ids.sort().reverse());
  assert.equal((await (await f.admin('blocks?limit=999')).json()).blocks.length, 50);
  assert.equal(f.env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM user_blocks').get().n, 56);
});

test('post and comment users can be released after source deletion, independently of other cookies, with immutable unblock logs', async t => {
  const f = await fixture(t), post = await f.create(), comment = await f.comment(post.id);
  await f.block('posts', post.id, 'permanent'); await f.block('comments', comment.id, '7d');
  const blocks = (await (await f.admin('blocks')).json()).blocks;
  assert.equal((await f.admin(`posts/${post.id}?force=1`, { method: 'DELETE' })).status, 200);
  const a = blocks.find(row => row.targetId === post.id), b = blocks.find(row => row.targetId === comment.id);
  const session = await issueAdminSession(getAdminConfig(f.env), NOW);
  const response = await unblockRoute({ env: f.env, request: f.request(`/api/admin/blocks/${a.id}/unblock`, {
    method: 'POST', headers: { Authorization: 'Bearer ' + session.token } }) });
  assert.equal(response.status, 200); assert.deepEqual(await response.json(), { ok: true });
  assert.equal((await f.access('/', { client: A })).status, 200);
  assert.equal((await f.access('/', { client: B })).status, 403);
  assert.equal((await f.admin(`blocks/${b.id}/unblock`, { method: 'POST' })).status, 200);
  assert.equal((await f.access('/', { client: B })).status, 200);
  assert.deepEqual((await (await f.admin('blocks')).json()).blocks, []);
  const logs = await (await f.logs('?category=content')).json(); noIdentity(logs);
  const releases = logs.logs.filter(row => row.eventType === 'unblock');
  assert.equal(releases.length, 2); assert.ok(releases.every(row => row.adminId === 'admin'));
  assert.match(formatAdminLog(releases[0]), /차단을 해제했습니다/);
  assert.equal((await (await f.logs('?category=auth')).json()).logs.length, 0);
  for (const sql of ['DELETE FROM user_block_events', 'UPDATE user_block_events SET duration=duration',
    'INSERT OR REPLACE INTO user_block_events SELECT * FROM user_block_events LIMIT 1']) assert.throws(() => f.env.DB.sqlite.exec(sql));
});

test('release preserves hidden content, reports and rate counters while updating author block status', async t => {
  const f = await fixture(t), post = await f.create();
  await f.pub(`/api/posts/${post.id}/report`, { method: 'POST', client: B });
  await f.admin(`posts/${post.id}/hide`, { method: 'POST' });
  await f.block('posts', post.id, '1d');
  const row = f.env.DB.sqlite.prepare('SELECT * FROM posts').get();
  const counters = f.env.DB.sqlite.prepare('SELECT * FROM rate_limits ORDER BY key').all();
  const reports = f.env.DB.sqlite.prepare('SELECT * FROM content_reports').all();
  const block = (await (await f.admin('blocks')).json()).blocks[0];
  assert.equal((await f.admin(`blocks/${block.id}/unblock`, { method: 'POST' })).status, 200);
  assert.deepEqual(f.env.DB.sqlite.prepare('SELECT * FROM posts').get(), row);
  assert.deepEqual(f.env.DB.sqlite.prepare('SELECT * FROM rate_limits ORDER BY key').all(), counters);
  assert.deepEqual(f.env.DB.sqlite.prepare('SELECT * FROM content_reports').all(), reports);
  assert.equal((await (await f.admin(`posts/${post.id}`)).json()).post.authorBlocked, false);
  assert.equal((await f.pub(`/api/posts/${post.id}`)).status, 404);
});

test('stale release cannot affect a reblock and simultaneous releases produce exactly one audit event', async t => {
  const f = await fixture(t), post = await f.create();
  await f.block('posts', post.id, '1d');
  const old = (await (await f.admin('blocks')).json()).blocks[0];
  await f.block('posts', post.id, 'permanent');
  const current = (await (await f.admin('blocks')).json()).blocks[0];
  assert.notEqual(old.id, current.id);
  assert.equal((await f.admin(`blocks/${old.id}/unblock`, { method: 'POST' })).status, 409);
  assert.equal((await f.access()).status, 403);
  const responses = await Promise.all(Array.from({ length: 8 }, () => f.admin(`blocks/${current.id}/unblock`, { method: 'POST' })));
  assert.deepEqual(responses.map(r => r.status).sort(), [200, ...Array(7).fill(409)]);
  assert.equal(f.env.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM user_block_events WHERE duration='unblocked'").get().n, 1);
  await f.block('posts', post.id, '7d');
  assert.equal((await f.admin(`blocks/${current.id}/unblock`, { method: 'POST' })).status, 409);
  assert.equal((await f.access()).status, 403);
});

test('audit insertion or block deletion failure rolls the complete release back', async t => {
  const f = await fixture(t), post = await f.create(); await f.block('posts', post.id, '1d');
  const block = f.env.DB.sqlite.prepare('SELECT * FROM user_blocks').get();
  const events = f.env.DB.sqlite.prepare('SELECT * FROM user_block_events').all();
  t.mock.method(console, 'error', () => {});
  for (const trigger of ["BEFORE INSERT ON user_block_events WHEN NEW.duration = 'unblocked'", 'BEFORE DELETE ON user_blocks']) {
    f.env.DB.sqlite.exec(`CREATE TRIGGER release_failure ${trigger} BEGIN SELECT RAISE(ABORT, 'private fixture failure'); END;`);
    const response = await f.admin(`blocks/${block.id}/unblock`, { method: 'POST' });
    assert.equal(response.status, 500); assert.ok(!(await response.text()).includes('private fixture'));
    assert.deepEqual(f.env.DB.sqlite.prepare('SELECT * FROM user_blocks').get(), block);
    assert.deepEqual(f.env.DB.sqlite.prepare('SELECT * FROM user_block_events').all(), events);
    assert.equal((await f.access()).status, 403);
    f.env.DB.sqlite.exec('DROP TRIGGER release_failure');
  }
});

test('list and release require admin sessions, valid cursors, methods and same-origin writes without caller tokens', async t => {
  const f = await fixture(t), post = await f.create(); await f.block('posts', post.id, '1d');
  const block = (await (await f.admin('blocks')).json()).blocks[0], path = `blocks/${block.id}/unblock`;
  for (const route of ['blocks', path]) {
    const unauthenticated = await handleModerationRequest(f.request('/api/admin/' + route, {
      method: route === path ? 'POST' : 'GET' }), f.env);
    assert.equal(unauthenticated.status, 401);
  }
  const expired = await issueAdminSession(getAdminConfig(f.env), NOW - 900000);
  assert.equal((await f.admin(path, { method: 'POST', headers: { Authorization: 'Bearer ' + expired.token } })).status, 401);
  for (const headers of [{ Origin: 'https://other.invalid' }, { 'Sec-Fetch-Site': 'cross-site' }]) {
    assert.equal((await f.admin(path, { method: 'POST', headers })).status, 403);
  }
  assert.equal((await f.admin('blocks', { method: 'POST' })).status, 405);
  assert.equal((await f.admin(path)).status, 405);
  assert.equal((await f.admin(path, { method: 'POST', body: { token: 'caller', id: block.id } })).status, 400);
  assert.equal((await f.admin('blocks/invalid/unblock', { method: 'POST' })).status, 400);
  for (const query of ['limit=0', 'limit=-1', 'limit=1.5', 'cursor=', 'cursor=bad',
    'cursor=' + Buffer.from(JSON.stringify([new Date(NOW).toISOString(), block.id, 'extra'])).toString('base64url')]) {
    assert.equal((await f.admin('blocks?' + query)).status, 400);
  }
  f.setNow(NOW + DAY);
  assert.deepEqual((await (await f.admin('blocks')).json()).blocks, []);
  assert.equal((await f.admin(path, { method: 'POST' })).status, 409);
  assert.equal((await f.admin(`blocks/${crypto.randomUUID()}/unblock`, { method: 'POST' })).status, 409);
  assert.equal(f.env.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM user_block_events WHERE duration='unblocked'").get().n, 0);
});

test('unblock activity pagination merges all block, release and admin events at tied timestamps exactly once', async t => {
  const f = await fixture(t), post = await f.create();
  for (let i = 0; i < 7; i++) {
    await f.block('posts', post.id, 'permanent');
    const block = (await (await f.admin('blocks')).json()).blocks[0];
    assert.equal((await f.admin(`blocks/${block.id}/unblock`, { method: 'POST' })).status, 200);
    f.env.ADMIN_DB.sqlite.prepare('INSERT INTO admin_audit_events VALUES (?,?,?,?,?,?,?)')
      .run(crypto.randomUUID(), 'hide', 'teacher7', 'post', post.id, 'item', new Date(NOW).toISOString());
  }
  const expected = [...f.env.DB.sqlite.prepare('SELECT id FROM user_block_events').all(),
    ...f.env.ADMIN_DB.sqlite.prepare('SELECT id FROM admin_audit_events').all()].map(row => row.id).sort().reverse();
  const seen = [], releases = []; let cursor;
  do {
    const page = await (await f.logs('?category=content&limit=3' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''))).json();
    noIdentity(page); seen.push(...page.logs.map(row => row.id)); releases.push(...page.logs.filter(row => row.eventType === 'unblock'));
    cursor = page.nextCursor;
  } while (cursor);
  assert.deepEqual(seen, expected); assert.equal(releases.length, 7);
});

for (const mode of ['empty string', 'closed stream', 'zero-byte stream']) {
  test(`unblock accepts a zero-byte POST represented as an ${mode}`, async t => {
    const f = await fixture(t), post = await f.create(); await f.block('posts', post.id, '1d');
    const block = (await (await f.admin('blocks')).json()).blocks[0];
    const session = await issueAdminSession(getAdminConfig(f.env), NOW);
    const body = mode === 'empty string' ? '' : new ReadableStream({ start(controller) {
      if (mode === 'zero-byte stream') controller.enqueue(new Uint8Array());
      controller.close();
    } });
    const request = new Request(f.request(`/api/admin/blocks/${block.id}/unblock`, {
      method: 'POST', headers: { Authorization: 'Bearer ' + session.token, ...(mode === 'empty string' ? { 'Content-Length': '0' } : {}) }
    }), { body, duplex: 'half' });
    assert.notEqual(request.body, null);
    const response = await unblockRoute({ request, env: f.env });
    assert.equal(response.status, 200); assert.deepEqual(await response.json(), { ok: true });
    assert.equal((await f.access()).status, 200);
    assert.equal(f.env.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM user_block_events WHERE duration='unblocked'").get().n, 1);
  });
}

test('unblock rejects a nonempty stream immediately, even with Content-Length zero, without reading the full payload or mutating D1', async t => {
  const f = await fixture(t), post = await f.create(); await f.block('posts', post.id, '1d');
  const block = f.env.DB.sqlite.prepare('SELECT * FROM user_blocks').get();
  const session = await issueAdminSession(getAdminConfig(f.env), NOW);
  let cancelled = false;
  const request = new Request(f.request(`/api/admin/blocks/${block.id}/unblock`, {
    method: 'POST', headers: { Authorization: 'Bearer ' + session.token, 'Content-Length': '0' }
  }), { body: new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('x')); },
    cancel() { cancelled = true; } }), duplex: 'half' });
  const response = await unblockRoute({ request, env: f.env });
  assert.equal(response.status, 400); assert.equal(cancelled, true);
  assert.deepEqual(f.env.DB.sqlite.prepare('SELECT * FROM user_blocks').get(), block);
  assert.equal(f.env.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM user_block_events WHERE duration='unblocked'").get().n, 0);
});

test('custom and maximum days retain normalized reasons in active blocks, reblock history and logs after release', async t => {
  const f = await fixture(t), post = await f.create();
  const reason = '  반복 도배\r\n<script>관리자 검토</script>  ';
  const normalized = '반복 도배\n<script>관리자 검토</script>';
  const first = await f.block('posts', post.id, '28d', reason);
  assert.equal(first.status, 200); assert.equal((await first.json()).reason, normalized);
  const original = (await (await f.admin('blocks')).json()).blocks[0];
  assert.equal(original.duration, '28d'); assert.equal(original.reason, normalized);
  assert.equal(original.expiresAt, new Date(NOW + 28 * DAY).toISOString());
  assert.equal((await f.block('posts', post.id, '36500d', '새 차단 사유')).status, 200);
  assert.equal(f.env.DB.sqlite.prepare('SELECT expires_at FROM user_blocks').get().expires_at, NOW + 36500 * DAY);
  assert.equal((await f.block('posts', post.id, 'permanent', '영구 사유')).status, 200);
  const current = (await (await f.admin('blocks')).json()).blocks[0];
  assert.equal(current.reason, '영구 사유'); assert.equal(current.expiresAt, null);
  assert.equal((await f.admin(`blocks/${current.id}/unblock`, { method: 'POST' })).status, 200);
  const events = f.env.DB.sqlite.prepare('SELECT reason FROM user_block_events ORDER BY rowid').all();
  assert.deepEqual(events.map(row => row.reason), [normalized, '새 차단 사유', '영구 사유', '영구 사유']);
  const logs = (await (await f.logs('?category=content')).json()).logs;
  const log = logs.find(row => row.duration === '28d');
  assert.equal(log.reason, normalized); assert.match(formatAdminLog(log), /28일 차단했습니다/);
  assert.ok(formatAdminLog(log).includes(normalized));
  noIdentity(logs);
});

test('invalid periods and reasons cause no mutation, and a 500-character Korean reason fits the bounded body', async t => {
  const f = await fixture(t), post = await f.create(), path = `posts/${post.id}/block`;
  for (const duration of ['0d', '-1d', '1.5d', '01d', '1e2d', '36501d', '999999999999d', 3, null, {}, 'days', 'permanent ']) {
    assert.equal((await f.block('posts', post.id, duration)).status, 400);
  }
  for (const reason of [undefined, null, 123, {}, [], '', ' \r\n\t ', 'x'.repeat(501), 'bad\u0000text', 'bad\u007ftext']) {
    assert.equal((await f.block('posts', post.id, '3d', reason === undefined ? null : reason)).status, 400);
  }
  assert.equal((await f.admin(path, { method: 'POST', body: { duration: '3d' } })).status, 400);
  assert.equal((await f.admin(path, { method: 'POST', body: { duration: '3d', reason: '사유', expiresAt: null } })).status, 400);
  assert.equal((await f.admin(path, { method: 'POST', body: 'x'.repeat(4097) })).status, 413);
  assert.equal(f.env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM user_blocks').get().n, 0);
  assert.equal(f.env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM user_block_events').get().n, 0);
  assert.equal((await f.block('posts', post.id, '3d', '가'.repeat(500))).status, 200);
  assert.equal(f.env.DB.sqlite.prepare('SELECT reason FROM user_blocks').get().reason.length, 500);
});

test('custom-period migration preserves exact block state and immutable event contents with unknown historical reasons', t => {
  const db = memoryD1(false, false); t.after(() => db.sqlite.close());
  db.sqlite.exec(readFileSync(new URL('./fixtures/content-before-user-blocks.sql', import.meta.url), 'utf8'));
  for (const name of ['0003_user_blocks.sql', '0004_cookie_user_blocks.sql']) {
    db.sqlite.exec(readFileSync(new URL('../cloudflare/migrations/' + name, import.meta.url), 'utf8'));
  }
  for (const [i, duration, expiration] of [[1, '1d', NOW - 1], [2, '7d', NOW + 7 * DAY], [3, 'permanent', null]]) {
    db.sqlite.prepare('INSERT INTO user_blocks VALUES (?,?,?,?,?,?,?,?,?)').run('cookie-author:v1:' + String(i).repeat(64),
      crypto.randomUUID(), duration, expiration, 'teacher7', 'post', crypto.randomUUID(), 'nickname', new Date(NOW).toISOString());
  }
  const blocks = db.sqlite.prepare('SELECT * FROM user_blocks ORDER BY id').all();
  const events = db.sqlite.prepare('SELECT * FROM user_block_events ORDER BY id').all();
  db.sqlite.exec(readFileSync(new URL('../cloudflare/migrations/0005_custom_block_periods.sql', import.meta.url), 'utf8'));
  assert.deepEqual(db.sqlite.prepare('SELECT * FROM user_blocks ORDER BY id').all().map(({ reason, ...row }) => ({ ...row })), blocks.map(row => ({ ...row })));
  assert.deepEqual(db.sqlite.prepare('SELECT * FROM user_block_events ORDER BY id').all().map(({ reason, ...row }) => ({ ...row })), events.map(row => ({ ...row })));
  assert.ok(db.sqlite.prepare('SELECT reason FROM user_blocks UNION ALL SELECT reason FROM user_block_events').all().every(row => row.reason === null));
  assert.match(formatAdminLog({ eventType: 'block', duration: '7d' }), /사유: 기록 없음/);
  for (const sql of ['DELETE FROM user_block_events', "UPDATE user_block_events SET reason='overwrite'",
    'INSERT OR REPLACE INTO user_block_events SELECT * FROM user_block_events LIMIT 1']) assert.throws(() => db.sqlite.exec(sql));
  const newId = crypto.randomUUID();
  db.sqlite.prepare(`INSERT INTO user_blocks (token,id,duration,expires_at,actor_id,target_type,target_id,target_text,created_at,reason)
    VALUES (?,?,'28d',?,'teacher7','post','target','nickname',?,'추가 사유')`)
    .run('cookie-author:v1:' + 'a'.repeat(64), newId, NOW + 28 * DAY, new Date(NOW).toISOString());
  assert.equal(db.sqlite.prepare('SELECT reason FROM user_block_events WHERE id=?').get(newId).reason, '추가 사유');
  for (const duration of ['0d', '01d', '36501d', '1.5d', 'abc']) {
    assert.throws(() => db.sqlite.prepare('UPDATE user_blocks SET duration=? WHERE id=?').run(duration, newId));
  }
  assert.equal(db.sqlite.prepare('PRAGMA quick_check').get().quick_check, 'ok');
  assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});

test('blocked navigation shows its duration, KST expiry and safely escaped multiline reason without loading assets', async t => {
  const f = await fixture(t), post = await f.create();
  const reason = '반복 도배\n<script>alert("test")</script> & <img src=x onerror=alert(1)>';
  assert.equal((await f.block('posts', post.id, '28d', reason)).status, 200);
  for (const path of ['/', '/detail.html?id=' + post.id, '/staff728419', '/unknown']) {
    const response = await f.access(path, { headers: { Accept: 'text/html', 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Mode': 'navigate' } },
      () => { throw new Error('Blocked navigation reached an asset handler'); });
    assert.equal(response.status, 403); assert.match(response.headers.get('Content-Type'), /^text\/html/);
    const html = await response.text();
    assert.ok(html.includes('중일분실물찾기') && html.includes('사이트 이용이 제한되었어요'));
    assert.ok(html.includes('28일') && html.includes(formatLogTime(new Date(NOW + 28 * DAY).toISOString())) && html.includes('한국 시간'));
    assert.ok(html.includes('반복 도배\n&lt;script&gt;alert(&quot;test&quot;)&lt;/script&gt; &amp; &lt;img'));
    assert.ok(!/<script\b|<img\b|<link\b|<iframe\b/i.test(html));
    assert.ok(html.includes('white-space:pre-wrap') && html.includes('overflow-wrap:anywhere') && html.includes('href="/"'));
    const nonce = /<style nonce="([a-f0-9]{32})">/.exec(html)?.[1]; assert.ok(nonce);
    const csp = response.headers.get('Content-Security-Policy');
    assert.ok(csp.includes(`style-src 'nonce-${nonce}'`) && csp.includes("default-src 'none'") && csp.includes("frame-ancestors 'none'"));
    assert.ok(!csp.includes('unsafe-inline'));
    assert.equal(response.headers.get('X-Frame-Options'), 'DENY');
    assert.equal(response.headers.get('Referrer-Policy'), 'no-referrer');
    assert.equal(response.headers.get('X-Robots-Tag'), 'noindex, noarchive');
    assert.equal(response.headers.get('Set-Cookie'), null); assert.equal(response.headers.get('Location'), null);
    noIdentity(html); assert.ok(!html.includes(post.id));
  }
  const fallback = await f.access('/'); assert.match(fallback.headers.get('Content-Type'), /^text\/html/);
});

test('permanent and historical blocks explain the absence of expiry and reason without inventing an end date', async t => {
  const f = await fixture(t), post = await f.create();
  assert.equal((await f.block('posts', post.id, 'permanent', '지속적인 악용')).status, 200);
  let response = await f.access('/', { headers: { Accept: 'text/html' } });
  let html = await response.text();
  assert.ok(html.includes('영구') && html.includes('해제 예정 없음') && html.includes('지속적인 악용'));
  assert.ok(html.includes('관리자가 차단을 해제하면 다시 이용할 수 있어요.'));
  f.env.DB.sqlite.prepare('UPDATE user_blocks SET id=?,reason=NULL').run(crypto.randomUUID());
  response = await f.access('/'); html = await response.text();
  assert.ok(html.includes('차단 사유가 기록되지 않았습니다.'));
  assert.ok(!html.includes('null') && !html.includes('undefined'));
});

test('blocked APIs return only the current cookie block as structured errors, including identity preparation', async t => {
  const f = await fixture(t), post = await f.create();
  assert.equal((await f.block('posts', post.id, '3d', '반복 신고 악용')).status, 200);
  for (const path of ['/api/posts', '/api/identity', '/api/admin/posts']) {
    for (const method of ['GET', 'POST', 'OPTIONS']) {
      const response = await f.access(path, { method, headers: { Accept: 'text/html', 'Sec-Fetch-Mode': 'navigate' } },
        () => { throw new Error('Blocked API continued'); });
      assert.equal(response.status, 403); assert.match(response.headers.get('Content-Type'), /^application\/json/);
      const body = await response.json();
      assert.equal(body.code, 'USER_BLOCKED');
      assert.deepEqual(body.block, { duration: '3d', expiresAt: new Date(NOW + 3 * DAY).toISOString(), reason: '반복 신고 악용' });
      assert.ok(body.error.includes('3일') && body.error.includes('반복 신고 악용'));
      noIdentity(body); assert.ok(!JSON.stringify(body).includes(post.id));
      assert.equal(response.headers.get('Set-Cookie'), null);
      assert.equal(response.headers.get('Access-Control-Allow-Origin'), null);
    }
  }
  const head = await f.access('/api/posts', { method: 'HEAD' });
  assert.equal(head.status, 403); assert.equal(await head.text(), '');
  assert.equal((await f.access('/', { client: B })).status, 200);
});

test('blocked asset requests stay nonexecutable 403s and long reasons wrap without external requests', async t => {
  const f = await fixture(t), post = await f.create();
  assert.equal((await f.block('posts', post.id, '7d', '가'.repeat(500))).status, 200);
  for (const [path, destination] of [['/js/app.js', 'script'], ['/css/admin.css', 'style'], ['/uploads/test.png', 'image']]) {
    const response = await f.access(path, { headers: { 'Sec-Fetch-Dest': destination, Accept: 'text/html' } });
    assert.equal(response.status, 403); assert.equal(await response.text(), '403 Forbidden');
    assert.match(response.headers.get('Content-Type'), /^text\/plain/);
    assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
  }
  const page = await f.access('/', { headers: { Accept: 'text/html' } });
  assert.ok((await page.text()).includes('가'.repeat(500)));
  const head = await f.access('/', { method: 'HEAD', headers: { Accept: 'text/html' } });
  assert.equal(head.status, 403); assert.match(head.headers.get('Content-Type'), /^text\/html/);
  assert.equal(await head.text(), '');
});
