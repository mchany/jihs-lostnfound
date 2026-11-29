import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { webcrypto, timingSafeEqual } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { memoryD1, memoryAdminD1 } from './d1.mjs';
import { onRequest as publicRoute } from '../functions/api/[[path]].js';
import { onRequest as reportsRoute } from '../functions/api/admin/reports/index.js';
import { handleModerationRequest } from '../functions/_shared/admin-moderation.js';
import { getAdminConfig, issueAdminSession, handleAdminRequest } from '../functions/_shared/admin.js';
import { formatAdminLog } from '../public/js/admin-log-format.js';
import { reportCookieKeys, REPORT_PREFIX, REPORT_WINDOW, memoryReportLimiter } from '../server/report-limits.js';
import { passwordCookie } from './password-identity-fixture.mjs';
import { handleAnonymousIdentity } from '../server/anonymous-identity.js';
import { parseSetCookie } from 'cookie';

Object.defineProperty(webcrypto.subtle, 'timingSafeEqual', {
  configurable: true, value: (a, b) => timingSafeEqual(Buffer.from(a), Buffer.from(b))
});
const NOW = Date.parse('2026-10-26T03:00:00.000Z');
const ORIGIN = 'https://reports-test.invalid';

async function fixture(t) {
  t.mock.method(Date, 'now', () => NOW);
  const deletedImages = [];
  const env = { DB: memoryD1(true, false), ADMIN_DB: memoryAdminD1(),
    PASSWORD_PEPPER: 'public-api-report-fixture-not-a-real-secret',
    ADMIN_TOKEN: 'unit-test-report-placeholder-token-not-a-credential',
    ADMIN_SESSION_SECRET: 'unit-test-report-placeholder-session-not-a-credential',
    ADMIN_TOTP_SECRET: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
    IMAGES: { async delete(key) { deletedImages.push(key); } } };
  t.after(() => { env.DB.sqlite.close(); env.ADMIN_DB.sqlite.close(); });
  const session = await issueAdminSession(getAdminConfig(env), NOW);
  const cookies = await Promise.all(Array.from({ length: 30 }, () => passwordCookie(ORIGIN, env)));
  function seed() {
    const postId = crypto.randomUUID(), commentId = crypto.randomUUID();
    const timestamp = new Date(NOW).toISOString();
    env.DB.sqlite.prepare(`INSERT INTO posts
      (id,type,item,location,simple_description,detailed_description,nickname,password_salt,password_hash,created_at,updated_at,photo)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(postId, 'lost', '[TEST] 우산', '[TEST] 교실', '[TEST] 설명', '[TEST] 상세',
        '[TEST] 작성자', 'private-salt', 'private-hash', timestamp, timestamp, '/uploads/00000000-0000-4000-8000-000000000001.png');
    env.DB.sqlite.prepare(`INSERT INTO post_comments (id,post_id,nickname,content,password_salt,password_hash,created_at)
      VALUES (?,?,?,?,?,?,?)`).run(commentId, postId, '[TEST] 댓글', '[TEST] 내용', 'private-salt', 'private-hash', timestamp);
    return { postId, commentId };
  }
  const pub = (path, method = 'GET', headers = {}, body) => publicRoute({ env,
    request: new Request(ORIGIN + path, { method, headers: { Origin: ORIGIN, 'CF-Connecting-IP': '192.0.2.8', Cookie: cookies[0], ...headers },
      ...(body ? { body: JSON.stringify(body) } : {}) }) });
  const report = (postId, commentId = null, client = 0, headers = {}) => pub(`/api/posts/${postId}${commentId ? `/comments/${commentId}` : ''}/report`,
    'POST', { Cookie: cookies[client], 'X-Report-Client': crypto.randomUUID(), ...headers });
  const adminRequest = (path, method = 'GET', headers = {}) => new Request(ORIGIN + '/api/admin/' + path,
    { method, headers: { Authorization: `Bearer ${session.token}`, Origin: ORIGIN, ...headers } });
  const admin = (path, method = 'GET', headers) => handleModerationRequest(adminRequest(path, method, headers), env);
  const getRow = (id, comment = false) => env.DB.sqlite.prepare(`SELECT * FROM ${comment ? 'post_comments' : 'posts'} WHERE id = ?`).get(id);
  return { env, seed, pub, report, admin, adminRequest, getRow, cookies, deletedImages };
}

test('reports enter the review queue without hiding a post; duplicates never increment it', async t => {
  const f = await fixture(t), { postId } = f.seed();
  const first = await f.report(postId);
  assert.equal(first.status, 201);
  assert.deepEqual(await first.json(), { ok: true });
  assert.equal(f.getRow(postId).report_count, 1);
  assert.equal((await f.report(postId)).status, 409);
  const responses = await Promise.all([f.report(postId, null, 1), f.report(postId, null, 1)]);
  assert.deepEqual(responses.map(r => r.status).sort(), [201, 409]);
  assert.equal(f.getRow(postId).hidden, 0);
  assert.equal((await f.report(postId, null, 2)).status, 201);
  const row = f.getRow(postId);
  assert.equal(row.report_count, 3); assert.equal(row.hidden, 0); assert.equal(row.report_hidden, 0);
  assert.equal(row.hidden_at, null);
  assert.equal((await f.pub(`/api/posts/${postId}`)).status, 200);
  const { reports } = await (await f.admin('reports')).json();
  assert.equal(reports.find(report => report.id === postId).reportCount, 3);
  const stored = JSON.stringify(f.env.DB.sqlite.prepare('SELECT * FROM content_reports').all());
  for (const secret of ['192.0.2.8', ...f.cookies, f.env.PASSWORD_PEPPER]) assert.ok(!stored.includes(secret));
});

test('comment reports leave it visible until a moderator hides it', async t => {
  const f = await fixture(t), { postId, commentId } = f.seed(), other = f.seed();
  assert.equal((await f.report(other.postId, commentId)).status, 404);
  for (let i = 0; i < 3; i++) assert.equal((await f.report(postId, commentId, i)).status, 201);
  assert.equal(f.getRow(commentId, true).report_count, 3);
  assert.equal(f.getRow(commentId, true).hidden, 0);
  assert.equal(f.getRow(postId).hidden, 0);
  const visible = await (await f.pub(`/api/posts/${postId}`)).json();
  assert.equal(visible.post.commentCount, 1);
  assert.equal((await f.admin(`comments/${commentId}/hide`, 'POST')).status, 200);
  const detail = await (await f.pub(`/api/posts/${postId}`)).json();
  assert.deepEqual(detail.post.comments, []); assert.equal(detail.post.commentCount, 0);
  assert.equal((await (await f.pub('/api/posts')).json()).posts.find(p => p.id === postId).commentCount, 0);
  assert.equal((await f.pub(`/api/posts/${postId}/comments/${commentId}`, 'DELETE', {}, { nickname: '[TEST] 댓글', password: 'test-password' })).status, 404);
});

test('report mutations enforce origin, methods, signed cookies and independent per-browser limits', async t => {
  t.mock.method(console, 'error', () => {});
  const f = await fixture(t), { postId } = f.seed();
  assert.equal((await f.report(postId, null, 0, { Origin: 'https://evil.invalid' })).status, 403);
  assert.equal((await f.report(postId, null, 0, { Origin: '' })).status, 403);
  assert.equal((await f.report(postId, null, 0, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await f.pub(`/api/posts/${postId}/report`)).status, 405);
  assert.equal(f.getRow(postId).report_count, 0);
  for (let i = 0; i < 20; i++) await f.report(crypto.randomUUID());
  assert.equal((await f.report(postId)).status, 429);
  assert.equal((await f.report(postId, null, 1)).status, 201);
  assert.equal((await f.report(postId, null, 2)).status, 201);
  assert.equal(f.getRow(postId).report_count, 2);
});

test('cookie identity deduplicates across changed client IDs, IPs, case and rate windows without touching password counters', async t => {
  const f = await fixture(t), { postId, commentId } = f.seed();
  assert.equal((await f.report(postId)).status, 201);
  const expected = await reportCookieKeys(f.cookies[0].split('=')[1].split('.')[1], 'post', postId);
  assert.equal(f.env.DB.sqlite.prepare('SELECT reporter_hash FROM content_reports').get().reporter_hash, expected.reporter);
  for (let i = 0; i < 25; i++) {
    const response = await f.report(postId.toUpperCase(), null, 0, {
      'X-Report-Client': crypto.randomUUID(), Cookie: f.cookies[0] + '; identity=' + i, 'CF-Connecting-IP': `192.0.2.${i + 50}`, 'X-Forwarded-For': `192.0.2.${i + 50}` });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error, '이미 신고한 게시글입니다.');
  }
  t.mock.method(Date, 'now', () => NOW + 2 * 3600000);
  assert.equal((await f.report(postId, null, 0, { 'X-Report-Client': '' })).status, 409);
  assert.equal(f.getRow(postId).report_count, 1);
  assert.equal((await f.report(postId, commentId)).status, 201);
  const other = f.seed();
  assert.equal((await f.pub(`/api/posts/${other.postId}/report`, 'POST')).status, 201);
  assert.equal(f.env.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM rate_limits WHERE key LIKE 'public-password:%'").get().n, 0);
});

test('concurrent requests for the same signed cookie commit exactly one report and reserve one quota slot', async t => {
  const f = await fixture(t), { postId, commentId } = f.seed();
  for (const comment of [null, commentId]) {
    const responses = await Promise.all(Array.from({ length: 40 }, (_, i) => f.report(postId, comment, 0, { 'X-Report-Client': crypto.randomUUID() })));
    assert.equal(responses.filter(response => response.status === 201).length, 1);
    const duplicates = responses.filter(response => response.status === 409);
    assert.equal(duplicates.length, 39);
    for (const response of duplicates) assert.equal((await response.json()).error, '이미 신고한 게시글입니다.');
  }
  assert.equal(f.getRow(postId).report_count, 1); assert.equal(f.getRow(commentId, true).report_count, 1);
  assert.equal(f.env.DB.sqlite.prepare('SELECT count FROM rate_limits').get().count, 2);
});

test('duplicate message takes precedence for hidden or reviewed targets and is independent of password rate-limit rows', async t => {
  const f = await fixture(t), { postId, commentId } = f.seed();
  await f.report(postId, commentId); await f.report(postId);
  for (const [type, id, comment] of [['comments', commentId, commentId], ['posts', postId, null]]) {
    await f.admin(`${type}/${id}/hide`, 'POST');
    assert.equal((await (await f.report(postId, comment)).json()).error, '이미 신고한 게시글입니다.');
    await f.admin(`${type}/${id}/unhide`, 'POST');
    assert.equal((await (await f.report(postId, comment)).json()).error, '이미 신고한 게시글입니다.');
  }
  f.env.DB.sqlite.exec('DELETE FROM rate_limits');
  assert.equal((await f.report(postId)).status, 409);
  assert.equal(f.getRow(postId).report_count, 0);
});

test('missing, forged, duplicate, foreign and expired cookies cannot write reports or quotas and never receive a cookie fallback', async t => {
  const f = await fixture(t), { postId, commentId } = f.seed();
  const foreign = await passwordCookie('https://foreign.invalid', {});
  for (const Cookie of ['', f.cookies[0].slice(0, -2) + '!!', `${f.cookies[0]}; ${f.cookies[1]}`, foreign, 'anonymousId=untrusted']) {
    for (const comment of [null, commentId]) {
      const response = await f.report(postId, comment, 0, { Cookie });
      assert.equal(response.status, 428); assert.equal((await response.json()).code, 'ANONYMOUS_ID_REQUIRED');
      assert.equal(response.headers.get('Set-Cookie'), null);
    }
  }
  assert.equal(f.env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM rate_limits').get().n, 0);
  assert.equal(f.env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM content_reports').get().n, 0);
  const secret = f.env.ANONYMOUS_ID_SECRET;
  f.env.ANONYMOUS_ID_SECRET = '';
  t.mock.method(console, 'error', () => {});
  const unavailable = await f.report(postId); assert.equal(unavailable.status, 503);
  assert.equal((await unavailable.json()).code, 'REPORT_UNAVAILABLE');
  f.env.ANONYMOUS_ID_SECRET = secret;
  t.mock.method(Date, 'now', () => NOW + 180 * 86400000);
  assert.equal((await f.report(postId)).status, 428);
  assert.equal(f.getRow(postId).report_count, 0);
});

test('reporting has no dependency on IP headers or password pepper and renewal keeps the same report identity', async t => {
  const f = await fixture(t), { postId } = f.seed();
  t.mock.method(Date, 'now', () => NOW + 151 * 86400000);
  f.env.PASSWORD_PEPPER = '';
  assert.equal((await f.report(postId, null, 0, { 'CF-Connecting-IP': '' })).status, 201);
  const response = await handleAnonymousIdentity(new Request(ORIGIN + '/api/identity', {
    method: 'POST', headers: { Origin: ORIGIN, Cookie: f.cookies[0] }
  }), f.env);
  const renewed = parseSetCookie(response.headers.get('Set-Cookie'));
  assert.equal(renewed.value.split('.')[1], f.cookies[0].split('=')[1].split('.')[1]);
  const duplicate = await f.report(postId, null, 0, { Cookie: `${renewed.name}=${renewed.value}`, 'CF-Connecting-IP': '192.0.2.99' });
  assert.equal(duplicate.status, 409); assert.equal((await duplicate.json()).error, '이미 신고한 게시글입니다.');
  assert.equal(f.getRow(postId).report_count, 1);
});

test('parallel different-target reports share exactly twenty slots per cookie, expire on time, and leave other browsers independent', async t => {
  const f = await fixture(t), posts = Array.from({ length: 40 }, () => f.seed());
  const responses = await Promise.all(posts.map(({ postId }) => f.report(postId)));
  assert.equal(responses.filter(r => r.status === 201).length, 20);
  const blocked = responses.filter(r => r.status === 429); assert.equal(blocked.length, 20);
  for (const response of blocked) { assert.equal(response.headers.get('Retry-After'), '3600'); assert.equal((await response.json()).code, 'REPORT_RATE_LIMITED'); }
  assert.equal(f.env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM content_reports').get().n, 20);
  const quota = f.env.DB.sqlite.prepare('SELECT count, reset_at FROM rate_limits').get(); assert.equal(quota.count, 21);
  const untouched = posts.find(post => f.getRow(post.postId).report_count === 0).postId;
  const reported = posts.find(post => f.getRow(post.postId).report_count === 1).postId;
  assert.equal((await f.report(reported)).status, 409);
  assert.equal((await f.report(untouched, null, 1)).status, 201);
  t.mock.method(Date, 'now', () => NOW + 30000);
  const retry = await f.report(untouched, null, 0, { 'CF-Connecting-IP': '192.0.2.100' });
  assert.equal(retry.status, 429); assert.equal(retry.headers.get('Retry-After'), '3570');
  assert.equal(f.env.DB.sqlite.prepare('SELECT reset_at FROM rate_limits WHERE count = 21').get().reset_at, quota.reset_at);
  t.mock.method(Date, 'now', () => NOW + REPORT_WINDOW);
  assert.equal((await f.report(untouched)).status, 201); assert.equal((await f.report(reported)).status, 409);
});

test('report transaction rolls back quota, ledger and hidden state when report insertion or its trigger fails', async t => {
  const f = await fixture(t), { postId } = f.seed(); t.mock.method(console, 'error', () => {});
  for (const sql of ["CREATE TRIGGER report_failure BEFORE INSERT ON content_reports BEGIN SELECT RAISE(ABORT, 'private error'); END",
    "CREATE TRIGGER report_failure BEFORE UPDATE OF report_count ON posts BEGIN SELECT RAISE(ABORT, 'private error'); END"]) {
    f.env.DB.sqlite.exec(sql);
    const response = await f.report(postId); assert.equal(response.status, 503);
    const body = await response.json(); assert.equal(body.code, 'REPORT_UNAVAILABLE'); assert.ok(!JSON.stringify(body).includes('private error'));
    assert.equal(f.env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM rate_limits').get().n, 0);
    assert.equal(f.env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM content_reports').get().n, 0);
    assert.equal(f.getRow(postId).report_count, 0); assert.equal(f.getRow(postId).hidden, 0);
    f.env.DB.sqlite.exec('DROP TRIGGER report_failure');
  }
});

test('legacy HMAC reports and counts survive; legacy IP quotas are ignored and only expired report quotas are cleaned', async t => {
  const f = await fixture(t), { postId } = f.seed();
  const legacyId = crypto.randomUUID();
  f.env.DB.sqlite.prepare('INSERT INTO content_reports (id, post_id, reporter_hash, created_at) VALUES (?, ?, ?, ?)')
    .run(legacyId, postId, 'public-password:v1:pair:' + 'a'.repeat(64), new Date(NOW).toISOString());
  const insert = f.env.DB.sqlite.prepare('INSERT INTO rate_limits VALUES (?, ?, ?)');
  insert.run('report:' + 'a'.repeat(64), 999, NOW + 3600000);
  insert.run('report:' + 'b'.repeat(64), 999, NOW - 1);
  for (const key of ['public-password:cookie:v1:keep', 'admin:keep', 'report:keep']) insert.run(key, 8, NOW - 1);
  assert.equal((await f.report(postId)).status, 201); assert.equal(f.getRow(postId).report_count, 2);
  assert.ok(f.env.DB.sqlite.prepare('SELECT id FROM content_reports WHERE id = ?').get(legacyId));
  assert.equal(f.env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM rate_limits WHERE key = ?').get('report:' + 'b'.repeat(64)).n, 0);
  assert.equal(f.env.DB.sqlite.prepare('SELECT count FROM rate_limits WHERE key = ?').get('report:' + 'a'.repeat(64)).count, 999);
  for (const key of ['public-password:cookie:v1:keep', 'admin:keep', 'report:keep']) assert.equal(f.env.DB.sqlite.prepare('SELECT count FROM rate_limits WHERE key = ?').get(key).count, 8);
  assert.equal((await f.report(postId, null, 1)).status, 201); assert.equal(f.getRow(postId).hidden, 0);
});

test('report quota cleanup is bounded and cookie digests separate targets while sharing one browser quota', async t => {
  const f = await fixture(t), { postId, commentId } = f.seed();
  const insert = f.env.DB.sqlite.prepare('INSERT INTO rate_limits VALUES (?, ?, ?)');
  for (let i = 0; i < 110; i++) insert.run(REPORT_PREFIX + 'expired:' + i, 1, NOW - 1);
  assert.equal((await f.report(postId)).status, 201);
  assert.equal(f.env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM rate_limits WHERE key LIKE ?').get(REPORT_PREFIX + 'expired:%').n, 10);
  const identity = f.cookies[0].split('=')[1].split('.')[1];
  const post = await reportCookieKeys(identity, 'post', postId), comment = await reportCookieKeys(identity, 'comment', commentId);
  assert.equal(post.rate, comment.rate); assert.notEqual(post.reporter, comment.reporter);
  const stored = JSON.stringify(f.env.DB.sqlite.prepare('SELECT * FROM rate_limits').all()) + JSON.stringify(f.env.DB.sqlite.prepare('SELECT * FROM content_reports').all());
  assert.ok(!stored.includes(identity) && !stored.includes(f.cookies[0]));
});

test('local cookie quota uses fixed windows and keeps other cookie quotas independent', () => {
  const limiter = memoryReportLimiter();
  for (let i = 0; i < 20; i++) limiter.reserve('a', NOW);
  assert.throws(() => limiter.reserve('a', NOW), error => error.status === 429 && error.retryAfter === 3600);
  assert.throws(() => limiter.reserve('a', NOW + 30000), error => error.retryAfter === 3570);
  assert.doesNotThrow(() => limiter.reserve('b', NOW));
  assert.doesNotThrow(() => limiter.reserve('a', NOW + REPORT_WINDOW));
});

test('review queue authenticates, filters, paginates tied dates and never exposes credentials or reporter hashes', async t => {
  const f = await fixture(t);
  for (let i = 0; i < 3; i++) {
    const { postId, commentId } = f.seed();
    await f.report(postId); await f.report(postId, commentId);
  }
  assert.equal((await reportsRoute({ env: f.env, request: new Request(ORIGIN + '/api/admin/reports') })).status, 401);
  const seen = new Set(); let cursor = '';
  do {
    const response = await reportsRoute({ env: f.env, request: f.adminRequest('reports?limit=2' + (cursor ? '&cursor=' + cursor : '')) });
    assert.equal(response.status, 200); assert.equal(response.headers.get('Cache-Control'), 'no-store');
    const body = await response.json();
    for (const row of body.reports) { assert.ok(!seen.has(row.id)); seen.add(row.id); assert.equal(row.reportCount, 1); }
    for (const secret of ['password', 'reporter', 'private-hash', 'private-salt']) assert.ok(!JSON.stringify(body).includes(secret));
    cursor = body.nextCursor;
  } while (cursor);
  assert.equal(seen.size, 6);
  for (const kind of ['post', 'comment']) {
    const body = await (await f.admin('reports?type=' + kind)).json();
    assert.equal(body.reports.length, 3); assert.ok(body.reports.every(r => r.type === kind));
  }
  for (const query of ['type=evil', 'limit=0', 'cursor=bad']) assert.equal((await f.admin('reports?' + query)).status, 400);
});

test('dismissal restores auto-hidden content, preserves manual hiding and records an immutable review log', async t => {
  const f = await fixture(t), { postId, commentId } = f.seed();
  for (let i = 0; i < 3; i++) { await f.report(postId, commentId, i); await f.report(postId, null, i); }
  const timestamp = new Date(NOW).toISOString();
  f.env.DB.sqlite.prepare('UPDATE posts SET hidden = 1, report_hidden = 1, hidden_at = ? WHERE id = ?').run(timestamp, postId);
  f.env.DB.sqlite.prepare('UPDATE post_comments SET hidden = 1, report_hidden = 1, hidden_at = ? WHERE id = ?').run(timestamp, commentId);
  assert.equal((await f.admin(`posts/${postId}/dismiss-reports`, 'POST')).status, 200);
  assert.equal(f.getRow(postId).report_count, 0); assert.equal(f.getRow(postId).hidden, 0);
  assert.equal(f.getRow(commentId, true).hidden, 1);
  assert.equal((await f.report(postId)).status, 409);
  assert.equal((await f.report(postId, null, 3)).status, 201);
  await f.admin(`posts/${postId}/hide`, 'POST');
  assert.equal((await f.admin(`posts/${postId}/dismiss-reports`, 'POST')).status, 200);
  assert.equal(f.getRow(postId).hidden, 1); assert.equal(f.getRow(postId).report_count, 0);
  assert.equal((await f.admin(`posts/${postId}/dismiss-reports`, 'POST')).status, 409);
  assert.equal((await f.admin(`comments/${commentId}/unhide`, 'POST')).status, 200);
  assert.equal(f.getRow(commentId, true).hidden, 0); assert.equal(f.getRow(commentId, true).report_count, 0);
  assert.equal((await f.admin(`posts/${postId}/unhide`, 'POST')).status, 200);
  assert.deepEqual((await (await f.admin('reports')).json()).reports, []);
  assert.equal(f.env.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM content_reports WHERE status = 'pending'").get().n, 0);
  const response = await handleAdminRequest(f.adminRequest('logs?category=content'), f.env);
  const { logs } = await response.json();
  const reviews = logs.filter(log => log.eventType === 'report_dismiss');
  assert.equal(reviews.length, 2); assert.ok(formatAdminLog(reviews[0]).includes('신고를 반려했습니다.'));
});

test('audit failure blocks report review; concurrent new reports require a fresh review snapshot', async t => {
  const f = await fixture(t), { postId } = f.seed();
  await f.report(postId);
  f.env.ADMIN_DB.sqlite.exec("CREATE TRIGGER fail_report_audit BEFORE INSERT ON admin_actions BEGIN SELECT RAISE(ABORT, 'fixture'); END");
  t.mock.method(console, 'error', () => {});
  assert.equal((await f.admin(`posts/${postId}/dismiss-reports`, 'POST')).status, 500);
  assert.equal(f.getRow(postId).report_count, 1);
  f.env.ADMIN_DB.sqlite.exec('DROP TRIGGER fail_report_audit');
  const original = f.env.DB.prepare.bind(f.env.DB);
  let injected = false;
  f.env.DB.prepare = sql => {
    const statement = original(sql);
    if (sql.startsWith('UPDATE posts SET hidden')) {
      const run = statement.run.bind(statement);
      statement.run = async () => {
        if (!injected) { injected = true; assert.equal((await f.report(postId, null, 1)).status, 201); }
        return run();
      };
    }
    return statement;
  };
  assert.equal((await f.admin(`posts/${postId}/dismiss-reports`, 'POST')).status, 409);
  assert.equal(f.getRow(postId).report_count, 2);
  assert.equal(f.env.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM content_reports WHERE status = 'pending'").get().n, 2);
});

test('permanent removal cascades report history and comments before deleting the image', async t => {
  const f = await fixture(t), { postId, commentId } = f.seed();
  await f.report(postId); await f.report(postId, commentId);
  assert.equal((await f.admin(`posts/${postId}?force=1`, 'DELETE')).status, 200);
  assert.equal(f.env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM content_reports').get().n, 0);
  assert.equal(f.getRow(commentId, true), undefined);
  assert.deepEqual(f.deletedImages, ['00000000-0000-4000-8000-000000000001.png']);
});

test('additive migration preserves every existing content/credential/visibility field and initializes counts to zero', t => {
  const db = memoryD1(false, false); t.after(() => db.sqlite.close());
  const legacy = readFileSync(new URL('./fixtures/content-before-user-blocks.sql', import.meta.url), 'utf8').split('CREATE TABLE content_reports')[0]
    .replace(/,\r?\n  report_count[^\r\n]+\r?\n  report_hidden[^\r\n]+/g, '');
  db.sqlite.exec(legacy);
  db.sqlite.exec(`INSERT INTO posts (id,type,item,location,simple_description,nickname,password_salt,password_hash,created_at,updated_at,hidden,hidden_at)
    VALUES ('legacy','lost','[TEST] old','[TEST] here','[TEST] text','[TEST] user','salt','hash','date','date',1,'hidden-date');
    INSERT INTO post_comments (id,post_id,nickname,content,password_salt,password_hash,created_at)
    VALUES ('comment','legacy','[TEST] user','[TEST] text','salt','hash','date');`);
  const before = db.sqlite.prepare('SELECT * FROM posts').get();
  const comment = db.sqlite.prepare('SELECT * FROM post_comments').get();
  db.sqlite.exec(readFileSync(new URL('../cloudflare/migrations/0002_content_reports.sql', import.meta.url), 'utf8'));
  assert.deepEqual({ ...db.sqlite.prepare('SELECT * FROM posts').get() }, { ...before, report_count: 0, report_hidden: 0 });
  assert.deepEqual({ ...db.sqlite.prepare('SELECT * FROM post_comments').get() }, { ...comment, report_count: 0, report_hidden: 0 });
  assert.equal(db.sqlite.prepare('PRAGMA foreign_key_check').all().length, 0);
});

test('report confirmation cancellation sends nothing and rapid repeated clicks submit only once', async () => {
  const source = readFileSync(new URL('../public/js/report.js', import.meta.url), 'utf8').replace(/^import .*;\r?\n/gm, '').replace('export async function', 'async function');
  for (const confirmed of [false, true]) {
    let requests = 0, release;
    const pending = new Promise(resolve => { release = resolve; });
    const context = { window: { confirm(message) { assert.equal(message, '정상 게시물에 대한 무분별한 신고 행위 시 사용이 제한될 수 있습니다'); return confirmed; } },
      async reportPost() { requests++; await pending; }, reportComment() { throw new Error('unexpected'); }, showToast() {} };
    runInNewContext(source + '; globalThis.submit = confirmReport;', context);
    const first = context.submit('post'); const second = context.submit('post');
    assert.equal(requests, confirmed ? 1 : 0); release();
    assert.equal(await first, confirmed); assert.equal(await second, false);
  }
});

test('both post and comment report UI display the exact duplicate message returned by the API', async () => {
  const source = readFileSync(new URL('../public/js/report.js', import.meta.url), 'utf8').replace(/^import .*;\r?\n/gm, '').replace('export async function', 'async function');
  const messages = [], calls = [];
  const rejectDuplicate = async (...args) => { calls.push(args); throw new Error('이미 신고한 게시글입니다.'); };
  const context = { window: { confirm: () => true }, reportPost: rejectDuplicate, reportComment: rejectDuplicate,
    showToast: message => messages.push(message) };
  runInNewContext(source + '; globalThis.submit = confirmReport;', context);
  assert.equal(await context.submit('post'), false);
  assert.equal(await context.submit('post', 'comment'), false);
  assert.deepEqual(calls, [['post'], ['post', 'comment']]);
  assert.deepEqual(messages, ['이미 신고한 게시글입니다.', '이미 신고한 게시글입니다.']);
});
