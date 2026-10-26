import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryD1 } from './d1.mjs';
import { onRequest } from '../functions/api/[[path]].js';
import { passwordCookie } from './password-identity-fixture.mjs';

test('public list, create, detail and exact TEST-row cleanup keep their response contract', async t => {
  const DB = memoryD1(true, false);
  t.after(() => DB.sqlite.close());
  const objects = new Map();
  const env = { DB, IMAGES: { async put(key, data) { objects.set(key, data); }, async delete(key) { objects.delete(key); } },
    // Isolated local fixtures: no deployed variables or secrets are read.
    PASSWORD_PEPPER: 'public-api-unit-test-fixture-not-a-real-secret', TURNSTILE_SECRET_KEY: 'test-only' };
  t.mock.method(globalThis, 'fetch', async () => Response.json({ success: true, action: 'post_create', hostname: 'public-test.invalid' }));
  const cookie = await passwordCookie('https://public-test.invalid', env);
  const request = (path, method = 'GET', body) => onRequest({ env, request: new Request(`https://public-test.invalid${path}`, {
    method, headers: { Origin: 'https://public-test.invalid', Cookie: cookie, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {})
  }) });
  const before = DB.sqlite.prepare('SELECT COUNT(*) AS n FROM posts').get().n;
  assert.equal((await request('/api/posts')).status, 200);
  const response = await request('/api/posts', 'POST', {
    type: 'lost', item: '[TEST]item', nickname: '[TEST]admin', location: '[TEST]location',
    eventDate: '2026-10-25', simpleDescription: '[TEST]description', password: 'test-password', turnstileToken: 'test-only'
  });
  assert.equal(response.status, 201);
  const { posts } = await response.json();
  assert.equal(posts.length, before + 1);
  const post = posts.find(post => post.nickname === '[TEST]admin');
  assert.ok(post && post.item.startsWith('[TEST]'));
  assert.ok(!('hidden' in post) && !('passwordHash' in post));
  const detail = await request(`/api/posts/${post.id}`);
  assert.equal(detail.status, 200);
  const { post: found } = await detail.json();
  assert.equal(found.nickname, '[TEST]admin');
  assert.ok(Array.isArray(found.comments) && !('passwordHash' in found));
  assert.equal((await request(`/api/posts/${post.id}`, 'DELETE', { password: 'test-password' })).status, 200);
  assert.equal(DB.sqlite.prepare('SELECT COUNT(*) AS n FROM posts').get().n, before);
  assert.equal(objects.size, 0);
});
