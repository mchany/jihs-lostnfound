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
  let action = 'post_create';
  t.mock.method(globalThis, 'fetch', async () => Response.json({ success: true, action, hostname: 'public-test.invalid' }));
  const cookie = await passwordCookie('https://public-test.invalid', env);
  const request = (path, method = 'GET', body) => onRequest({ env, request: new Request(`https://public-test.invalid${path}`, {
    method, headers: { Origin: 'https://public-test.invalid', Cookie: cookie, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {})
  }) });
  const before = DB.sqlite.prepare('SELECT COUNT(*) AS n FROM posts').get().n;
  assert.equal((await request('/api/posts')).status, 200);
  const input = {
    type: 'lost', item: '[TEST]item', nickname: '[TEST]admin', location: '[TEST]location',
    eventDate: '2026-10-25', simpleDescription: '[TEST]description', password: 'test-password', turnstileToken: 'test-only'
  };
  assert.equal((await request('/api/posts', 'POST', { ...input, photo: 'data:image/png;base64,AQID' })).status, 400);
  assert.equal(objects.size, 0);

  const chunk = new Uint8Array(1024 * 1024);
  let chunks = 0;
  let cancelled = false;
  const body = new ReadableStream({
    pull(controller) {
      if (chunks === 12) controller.close();
      else { chunks++; controller.enqueue(chunk); }
    },
    cancel() { cancelled = true; }
  });
  const oversized = await onRequest({ env, request: new Request('https://public-test.invalid/api/posts', {
    method: 'POST', headers: { Origin: 'https://public-test.invalid', Cookie: cookie }, body, duplex: 'half'
  }) });
  assert.equal(oversized.status, 413);
  assert.equal(cancelled, true);
  assert.ok(chunks < 12);

  const response = await request('/api/posts', 'POST', input);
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

  // Another request can replace the photo and resolve the post after this
  // text-only edit reads it. The save should preserve those committed changes.
  const concurrentFilename = `${crypto.randomUUID()}.png`;
  const concurrentPhoto = `/uploads/${concurrentFilename}`;
  objects.set(concurrentFilename, new Uint8Array([1]));
  const prepare = DB.prepare;
  let committedConcurrentEdit = false;
  const interleave = t.mock.method(DB, 'prepare', sql => {
    const statement = prepare(sql);
    if (sql.trimStart().startsWith('UPDATE posts SET type')) {
      const run = statement.run.bind(statement);
      statement.run = async () => {
        DB.sqlite.prepare('UPDATE posts SET photo = ?, resolved = 1 WHERE id = ?').run(concurrentPhoto, post.id);
        committedConcurrentEdit = true;
        return run();
      };
    }
    return statement;
  });
  action = 'post_update';
  assert.equal((await request(`/api/posts/${post.id}`, 'PUT', { ...input, item: '[TEST] refreshed', photo: found.photo })).status, 200);
  interleave.mock.restore();
  assert.ok(committedConcurrentEdit);
  const updated = DB.sqlite.prepare('SELECT photo, resolved FROM posts WHERE id = ?').get(post.id);
  assert.equal(updated.photo, concurrentPhoto);
  assert.equal(updated.resolved, 1);
  assert.equal((await request(`/api/posts/${post.id}`, 'DELETE', { password: 'test-password' })).status, 200);
  assert.equal(DB.sqlite.prepare('SELECT COUNT(*) AS n FROM posts').get().n, before);
  assert.equal(objects.size, 0);
});
