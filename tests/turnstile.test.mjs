import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryD1 } from './d1.mjs';
import { hashPassword } from '../functions/_shared/security.js';
import { onRequest } from '../functions/api/[[path]].js';
import { passwordCookie } from './password-identity-fixture.mjs';

const HOST = 'turnstile-test.invalid';
const PEPPER = 'isolated-turnstile-test-pepper-not-a-real-secret';
const input = { type: 'lost', item: '[TEST] item', nickname: '[TEST] author', location: '[TEST] room',
  eventDate: '2026-10-26', simpleDescription: '[TEST] description', password: 'test-password' };

for (const action of ['post_update', 'comment_create', 'comment_update']) {
  test(`${action} requires a fresh token for the correct action and host before changing D1 or R2`, async t => {
    const DB = memoryD1(true, false);
    t.after(() => DB.sqlite.close());
    const objects = new Map();
    const env = { DB, PASSWORD_PEPPER: PEPPER, TURNSTILE_SECRET_KEY: 'isolated-test-secret', IMAGES: {
      async put(key, value) { objects.set(key, value); }, async delete(key) { objects.delete(key); }
    } };
    const postId = crypto.randomUUID(), commentId = crypto.randomUUID();
    const credentials = await hashPassword(input.password, PEPPER);
    DB.sqlite.prepare(`INSERT INTO posts (id,type,item,location,simple_description,nickname,password_salt,password_hash,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(postId, 'lost', '[TEST] original', input.location, input.simpleDescription, input.nickname,
      credentials.passwordSalt, credentials.passwordHash, '2026-10-26', '2026-10-26');
    DB.sqlite.prepare(`INSERT INTO post_comments (id,post_id,nickname,content,password_salt,password_hash,created_at)
      VALUES (?,?,?,?,?,?,?)`).run(commentId, postId, input.nickname, '[TEST] original', credentials.passwordSalt, credentials.passwordHash, '2026-10-26');
    const method = action === 'comment_create' ? 'POST' : 'PUT';
    const path = `/api/posts/${postId}` + (action === 'comment_create' ? '/comments' : action === 'comment_update' ? `/comments/${commentId}` : '');
    const payload = action === 'post_update' ? { ...input, photo: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aGxkAAAAASUVORK5CYII=' }
      : { nickname: input.nickname, password: input.password, content: '[TEST] changed' };
    let validation = { success: true, action, hostname: HOST };
    let mode = 'json';
    let calls = 0;
    let requestNumber = 0;
    let requestIp;
    const used = new Set();
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      calls++;
      assert.equal(url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
      const body = JSON.parse(options.body);
      assert.equal(body.secret, env.TURNSTILE_SECRET_KEY);
      assert.equal(body.remoteip, requestIp);
      assert.match(body.idempotency_key, /^[a-f0-9-]{36}$/);
      if (mode === 'network') throw new TypeError('offline');
      if (mode === 'http') return new Response('', { status: 503 });
      if (mode === 'malformed') return new Response('{');
      if (mode === 'replay') {
        if (used.has(body.response)) return Response.json({ success: false, 'error-codes': ['timeout-or-duplicate'] });
        used.add(body.response);
      }
      return Response.json(validation);
    });
    // Independent clients isolate Siteverify cases from the shared password quota.
    const send = async token => {
      requestIp = `192.0.2.${++requestNumber}`;
      const cookie = await passwordCookie('https://' + HOST, env);
      return onRequest({ env, request: new Request('https://' + HOST + path, {
      method, headers: { Origin: 'https://' + HOST, 'Content-Type': 'application/json', 'CF-Connecting-IP': requestIp, Cookie: cookie },
      body: JSON.stringify({ ...payload, ...(token === undefined ? {} : { turnstileToken: token }) })
    }) }); };
    const snapshot = () => JSON.stringify({ posts: DB.sqlite.prepare('SELECT * FROM posts').all(),
      comments: DB.sqlite.prepare('SELECT * FROM post_comments').all(), objects: [...objects] });
    const before = snapshot();
    for (const token of [undefined, '', 123, 'x'.repeat(2049)]) {
      assert.equal((await send(token)).status, 403);
      assert.equal(snapshot(), before);
    }
    assert.equal(calls, 0);
    for (const result of [{ success: false, action, hostname: HOST }, { success: true, action: 'post_create', hostname: HOST },
      { success: true, action, hostname: 'other.invalid' }, { success: 'true', action, hostname: HOST }]) {
      validation = result;
      assert.equal((await send('test-token')).status, 403);
      assert.equal(snapshot(), before);
    }
    validation = { success: true, action, hostname: HOST };
    for (mode of ['network', 'http', 'malformed']) {
      assert.equal((await send('test-token')).status, 403);
      assert.equal(snapshot(), before);
    }
    const secret = env.TURNSTILE_SECRET_KEY;
    env.TURNSTILE_SECRET_KEY = '';
    assert.equal((await send('test-token')).status, 403);
    assert.equal(snapshot(), before);
    env.TURNSTILE_SECRET_KEY = secret;
    mode = 'replay';
    const response = await send('fresh-test-token');
    assert.equal(response.status, action === 'comment_create' ? 201 : 200);
    assert.ok(!JSON.stringify(await response.json()).includes('turnstileToken'));
    const saved = snapshot();
    assert.notEqual(saved, before);
    assert.equal((await send('fresh-test-token')).status, 403);
    assert.equal(snapshot(), saved);
    // Deleting a comment remains password-protected without a Turnstile requirement.
    const deleted = await onRequest({ env, request: new Request(`https://${HOST}/api/posts/${postId}/comments/${commentId}`, {
      method: 'DELETE', headers: { Cookie: await passwordCookie('https://' + HOST, env) }, body: JSON.stringify({ nickname: input.nickname, password: input.password })
    }) });
    assert.equal(deleted.status, 200);
  });
}
