import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, copyFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { hashPassword } from '../server/security.js';
import { copyIdentitySupport } from './identity-fixture.mjs';

test('isolated local HTTP server shares quotas across routes, ignores spoofed client IP and returns Retry-After', { timeout: 15000 }, async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'jihs-password-test-'));
  let child;
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit'); child.kill(); await exited;
    }
    assert.ok(path.resolve(root).startsWith(path.resolve(tmpdir()) + path.sep + 'jihs-password-test-'));
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(path.join(root, 'server')); await mkdir(path.join(root, 'data'));
  await copyIdentitySupport(root);
  for (const file of ['server.js', 'server/storage.js', 'server/security.js', 'server/validation.js', 'server/password-attempts.js']) {
    await copyFile(new URL('../' + file, import.meta.url), path.join(root, file));
  }
  await writeFile(path.join(root, 'package.json'), '{"type":"module"}');
  const fields = await hashPassword('1234');
  const postId = crypto.randomUUID(), otherId = crypto.randomUUID(), commentId = crypto.randomUUID();
  const record = { id: postId, type: 'lost', item: '[TEST] item', location: '[TEST] here', nickname: 'author',
    simpleDescription: '[TEST] text', createdAt: new Date().toISOString(), ...fields,
    comments: [{ id: commentId, nickname: 'author', content: '[TEST] comment', ...fields }] };
  await writeFile(path.join(root, 'data/posts.json'), JSON.stringify([record, { ...record, id: otherId, comments: [] }]));
  const reservation = createServer(); reservation.listen(0, '127.0.0.1'); await once(reservation, 'listening');
  const port = reservation.address().port; await new Promise(resolve => reservation.close(resolve));
  child = spawn(process.execPath, ['server.js'], { cwd: root, env: { PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  await Promise.race([once(child.stdout, 'data'), once(child, 'exit').then(() => { throw new Error('Fixture server did not start'); })]);
  const origin = `http://127.0.0.1:${port}`;
  let clientNumber = 0;
  const call = (suffix, method = 'POST', body = { password: '1234' }) => fetch(origin + '/api/posts/' + postId + suffix,
    { method, headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.' + (++clientNumber) }, body: JSON.stringify(body) });
  for (let i = 0; i < 10; i++) assert.equal((await call('/verify')).status, 200);
  const response = await call('', 'DELETE');
  assert.equal(response.status, 429); assert.ok(Number(response.headers.get('Retry-After')) > 0);
  assert.equal((await response.json()).code, 'PASSWORD_RATE_LIMITED');
  assert.equal((await fetch(origin + '/api/posts/' + otherId + '/verify', { method: 'POST', body: JSON.stringify({ password: '1234' }) })).status, 200);
  for (let i = 0; i < 10; i++) assert.equal((await call('/comments/' + commentId, 'DELETE', { nickname: 'wrong-' + i, password: '1234' })).status, 403);
  assert.equal((await call('/comments/' + commentId, 'DELETE', { nickname: 'author', password: '1234' })).status, 429);
  const detail = await (await fetch(origin + '/api/posts/' + postId)).json();
  assert.equal(detail.post.comments.length, 1);
});
