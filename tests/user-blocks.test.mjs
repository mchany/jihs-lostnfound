import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, timingSafeEqual, webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { memoryD1, memoryAdminD1 } from './d1.mjs';
import { onRequest as middleware } from '../functions/_middleware.js';
import { onRequest as publicRoute } from '../functions/api/[[path]].js';
import { handleModerationRequest } from '../functions/_shared/admin-moderation.js';
import { handleAdminRequest, issueAdminSession, getAdminConfig } from '../functions/_shared/admin.js';
import { passwordAttemptKeys, passwordNetworkToken } from '../server/password-attempts.js';
import { formatAdminLog } from '../public/js/admin-log-format.js';

const ORIGIN = 'https://blocks-test.invalid';
const SECRET = 'user-block-unit-test-fixture-not-a-real-secret';
const NOW = Date.parse('2026-10-26T03:00:00Z');
const DAY = 86400000;
const A = '192.0.2.11', B = '192.0.2.12', ADMIN = '192.0.2.13';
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
  function request(path, { method = 'GET', body, headers = {}, ip = A } = {}) {
    return new Request(ORIGIN + path, { method, headers: { 'CF-Connecting-IP': ip,
      Origin: ORIGIN, 'Content-Type': 'application/json', ...headers },
      ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}) });
  }
  const pub = (path, options) => publicRoute({ request: request(path, options), env });
  async function admin(path, options = {}) {
    const session = await issueAdminSession(getAdminConfig(env), now);
    return handleModerationRequest(request('/api/admin/' + path, { ...options, ip: ADMIN,
      headers: { Authorization: 'Bearer ' + session.token, ...options.headers } }), env);
  }
  async function logs(query = '') {
    const session = await issueAdminSession(getAdminConfig(env), now);
    return handleAdminRequest(request('/api/admin/logs' + query, { ip: ADMIN,
      headers: { Authorization: 'Bearer ' + session.token } }), env);
  }
  async function create(ip = A) {
    const response = await pub('/api/posts', { method: 'POST', ip, body: { type: 'lost', item: '[TEST] item',
      nickname: '[TEST] same name', location: '[TEST] room', eventDate: '2026-10-26',
      simpleDescription: '[TEST] description', password: 'test-password', turnstileToken: 'post_create' } });
    assert.equal(response.status, 201);
    const posts = (await response.json()).posts;
    const ids = new Set(env.DB.sqlite.prepare('SELECT id FROM posts WHERE author_token = ?').all(await passwordNetworkToken(SECRET, ip)).map(r => r.id));
    return posts.find(p => ids.has(p.id));
  }
  async function comment(postId, ip = B) {
    const response = await pub(`/api/posts/${postId}/comments`, { method: 'POST', ip,
      body: { nickname: '[TEST] commenter', content: '[TEST] content', password: 'test-password', turnstileToken: 'comment_create' } });
    assert.equal(response.status, 201);
    return (await response.json()).comments.at(-1);
  }
  async function access(path = '/', options = {}, next = async () => new Response('allowed', {
    headers: { 'Cache-Control': 'public, max-age=31536000, immutable', 'Content-Type': 'text/html' } })) {
    return middleware({ request: request(path, options), env, next });
  }
  const block = (type, id, duration) => admin(`${type}/${id}/block`, { method: 'POST', body: { duration } });
  return { env, request, pub, admin, logs, create, comment, access, block, setNow(value) { now = value; } };
}

function noIdentity(value) {
  const text = JSON.stringify(value);
  for (const secret of [A, B, SECRET, 'author_token', 'public-password:v1:', 'password_hash']) assert.ok(!text.includes(secret), secret);
}

test('network and target HMACs retain the exact pre-existing wire format', async () => {
  const id = 'AABBCCDD-1111-4000-8000-000000000001';
  const digest = parts => createHmac('sha256', SECRET).update(JSON.stringify(['public-password:v1:', ...parts])).digest('hex');
  const network = digest(['network', A]);
  const keys = await passwordAttemptKeys(SECRET, A, 'comment', id);
  assert.deepEqual(keys, { pair: 'public-password:v1:pair:' + digest(['pair', A, 'comment', id.toLowerCase()]),
    burst: 'public-password:v1:burst:' + network, network: 'public-password:v1:network:' + network,
    failure: 'public-password:v1:failure:' + digest(['failure', 'comment', id.toLowerCase()]) });
  assert.equal(await passwordNetworkToken(SECRET, A), keys.network);
});

test('creation captures the trusted creator HMAC; editing and reporting cannot replace it or expose it', async t => {
  const f = await fixture(t), post = await f.create(), comment = await f.comment(post.id);
  const postToken = await passwordNetworkToken(SECRET, A), commentToken = await passwordNetworkToken(SECRET, B);
  const postRow = () => f.env.DB.sqlite.prepare('SELECT * FROM posts WHERE id = ?').get(post.id);
  assert.equal(postRow().author_token, postToken);
  assert.equal(f.env.DB.sqlite.prepare('SELECT author_token FROM post_comments WHERE id = ?').get(comment.id).author_token, commentToken);
  const updated = await f.pub(`/api/posts/${post.id}`, { method: 'PUT', ip: B,
    body: { type: 'lost', item: '[TEST] edited', nickname: '[TEST] renamed', location: '[TEST] room', eventDate: '2026-10-26',
      simpleDescription: '[TEST] edited', password: 'test-password', turnstileToken: 'post_update' } });
  assert.equal(updated.status, 200); assert.equal(postRow().author_token, postToken);
  assert.equal((await f.pub(`/api/posts/${post.id}/report`, { method: 'POST', ip: B })).status, 201);
  const detail = await f.admin(`posts/${post.id}`).then(r => r.json());
  assert.equal(detail.post.canBlock, true); assert.equal(detail.post.comments[0].canBlock, true);
  for (const value of [post, comment, await updated.json(), detail,
    await f.pub(`/api/posts/${post.id}`).then(r => r.json()), await f.admin('posts').then(r => r.json()),
    await f.admin('reports').then(r => r.json())]) noIdentity(value);
  assert.equal((await f.block('posts', post.id, '1d')).status, 200);
  assert.equal((await f.access('/', { ip: A })).status, 403);
  assert.equal((await f.access('/', { ip: B })).status, 200);
});

for (const [duration, offset] of [['1d', DAY], ['7d', 7 * DAY], ['permanent', null]]) {
  test(`${duration} stores expiration and enforces its exact boundary on all surfaces`, async t => {
    const f = await fixture(t), post = await f.create();
    const blocked = await f.block('posts', post.id, duration);
    assert.equal(blocked.status, 200);
    const expected = offset === null ? null : NOW + offset;
    assert.deepEqual(await blocked.json(), { ok: true, duration, expiresAt: expected === null ? null : new Date(expected).toISOString(), blocksCurrentNetwork: false });
    const row = f.env.DB.sqlite.prepare('SELECT * FROM user_blocks').get();
    assert.equal(row.expires_at, expected); assert.equal(row.duration, duration);
    let calls = 0;
    for (const path of ['/', '/index.html', '/detail.html?id=' + post.id, '/js/app.js', '/css/admin.css', '/unknown',
      '/api/posts', '/api/config', '/api/posts/' + post.id + '/report', '/uploads/test.png', '/staff728419', '/api/admin/login', '/api/admin/posts']) {
      for (const method of ['GET', 'HEAD', 'POST', 'OPTIONS']) {
        const response = await f.access(path, { method, headers: { Cookie: 'changed=true', 'X-Forwarded-For': B,
          'X-Report-Client': crypto.randomUUID() } }, () => { calls++; return new Response('bypass'); });
        assert.equal(response.status, 403, path);
        assert.equal(await response.text(), method === 'HEAD' ? '' : '403 Forbidden');
        for (const header of ['cache-control', 'cdn-cache-control', 'cloudflare-cdn-cache-control']) assert.equal(response.headers.get(header), 'no-store');
      }
    }
    assert.equal(calls, 0);
    assert.equal((await f.access('/', { ip: B })).status, 200);
    const detail = await f.admin(`posts/${post.id}`).then(r => r.json());
    assert.equal(detail.post.authorBlocked, true);
    assert.equal(detail.post.blockExpiresAt, expected === null ? null : new Date(expected).toISOString());
    f.setNow(expected === null ? NOW + 100 * 365 * DAY : expected - 1);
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

test('comment blocking targets the commenter, same-IP authors share a block and deletion never removes it', async t => {
  const f = await fixture(t), post = await f.create(), other = await f.create(B), comment = await f.comment(post.id, B);
  assert.equal((await f.block('comments', comment.id, '7d')).status, 200);
  assert.equal((await f.access('/', { ip: A })).status, 200);
  assert.equal((await f.access('/', { ip: B })).status, 403);
  const detail = await f.admin(`posts/${post.id}`).then(r => r.json());
  assert.equal(detail.post.authorBlocked, false); assert.equal(detail.post.comments[0].authorBlocked, true);
  assert.equal((await f.admin(`posts/${other.id}`).then(r => r.json())).post.authorBlocked, true);
  assert.equal((await f.admin(`posts/${post.id}?force=1`, { method: 'DELETE' })).status, 200);
  assert.equal((await f.access('/', { ip: B })).status, 403);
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
  assert.equal((await f.block('posts', post.id, '7d')).status, 500);
  assert.deepEqual(f.env.DB.sqlite.prepare('SELECT * FROM user_blocks').get(), before);
  assert.equal(f.env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM user_block_events').get().n, 2);
});

test('an administrator sharing the target network is blocked too and the response instructs the UI to reload', async t => {
  const f = await fixture(t), post = await f.create(ADMIN);
  const response = await f.block('posts', post.id, '1d');
  assert.equal(response.status, 200); assert.equal((await response.json()).blocksCurrentNetwork, true);
  assert.equal((await f.access('/staff728419', { ip: ADMIN })).status, 403);
  assert.equal((await f.access('/api/admin/posts', { ip: ADMIN })).status, 403);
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
    { duration: 'permanent', token: await passwordNetworkToken(SECRET, B) }, { duration: 'constructor' }]) {
    assert.equal((await f.admin(path, { method: 'POST', body })).status, 400);
  }
  assert.equal((await f.admin(path, { method: 'POST', body: 'x'.repeat(1025) })).status, 413);
  assert.equal((await f.block('posts', crypto.randomUUID(), '1d')).status, 404);
  f.env.DB.sqlite.prepare('UPDATE posts SET author_token = NULL WHERE id = ?').run(post.id);
  const legacy = await f.admin('posts/' + post.id).then(r => r.json());
  assert.equal(legacy.post.canBlock, false);
  assert.equal((await f.block('posts', post.id, '1d')).status, 409);
  assert.equal(f.env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM user_blocks').get().n, 0);
});

test('middleware fails closed on missing IP/secret/storage; allowed HEAD/static responses retain security headers', async t => {
  const f = await fixture(t);
  for (const change of [{ PASSWORD_PEPPER: 'short' }, { DB: null }]) {
    const env = { ...f.env, ...change };
    assert.equal((await middleware({ request: f.request('/'), env, next() { throw new Error('bypass'); } })).status, 503);
  }
  assert.equal((await f.access('/', { ip: '' })).status, 503);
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
  const full = readFileSync(new URL('../cloudflare/schema.sql', import.meta.url), 'utf8');
  db.sqlite.exec(full.split('-- Apply to the content DB before deploying')[0]);
  const id = crypto.randomUUID();
  db.sqlite.prepare(`INSERT INTO posts (id,type,item,location,simple_description,nickname,password_salt,password_hash,created_at,updated_at)
    VALUES (?,'lost','old','here','text','nickname','salt','hash','date','date')`).run(id);
  db.sqlite.prepare("INSERT INTO post_comments (id,post_id,nickname,content,password_salt,password_hash,created_at) VALUES ('comment',?,'name','text','salt','hash','date')").run(id);
  db.sqlite.prepare("INSERT INTO content_reports (id,post_id,reporter_hash,created_at) VALUES ('report',?,'legacy-hash','date')").run(id);
  db.sqlite.exec("INSERT INTO rate_limits VALUES ('existing',3,1234)");
  const post = db.sqlite.prepare('SELECT * FROM posts').get(), comment = db.sqlite.prepare('SELECT * FROM post_comments').get();
  db.sqlite.exec(readFileSync(new URL('../cloudflare/migrations/0003_user_blocks.sql', import.meta.url), 'utf8'));
  assert.deepEqual({ ...db.sqlite.prepare('SELECT * FROM posts').get() }, { ...post, author_token: null });
  assert.deepEqual({ ...db.sqlite.prepare('SELECT * FROM post_comments').get() }, { ...comment, author_token: null });
  assert.equal(db.sqlite.prepare('SELECT reporter_hash FROM content_reports').get().reporter_hash, 'legacy-hash');
  assert.equal(db.sqlite.prepare('SELECT count FROM rate_limits').get().count, 3);
  assert.equal(db.sqlite.prepare('PRAGMA foreign_key_check').all().length, 0);
});
