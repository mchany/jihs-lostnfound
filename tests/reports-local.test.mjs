import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, copyFile, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { copyIdentitySupport } from './identity-fixture.mjs';
import { parseSetCookie } from 'cookie';
import { IDENTITY_SECRET } from './password-identity-fixture.mjs';

test('local reports use signed cookies independently on one IP, persist across restarts and still hide at three reports', { timeout: 15000 }, async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'jihs-report-test-'));
  let child;
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit'); child.kill(); await exited;
    }
    assert.ok(path.resolve(root).startsWith(path.resolve(tmpdir()) + path.sep + 'jihs-report-test-'));
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(path.join(root, 'server')); await mkdir(path.join(root, 'data'));
  await copyIdentitySupport(root);
  for (const file of ['server.js', 'server/storage.js', 'server/security.js', 'server/validation.js', 'server/password-attempts.js']) {
    await copyFile(new URL('../' + file, import.meta.url), path.join(root, file));
  }
  await writeFile(path.join(root, 'package.json'), '{"type":"module"}');
  const postId = crypto.randomUUID(), commentId = crypto.randomUUID();
  const record = { id: postId, type: 'lost', item: '[TEST] item', location: '[TEST] location', nickname: '[TEST] author',
    simpleDescription: '[TEST] text', detailedDescription: '[TEST] detail', passwordSalt: 'private', passwordHash: 'private',
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), photo: '/uploads/' + crypto.randomUUID() + '.png',
    comments: [{ id: commentId, nickname: '[TEST] author', content: '[TEST] comment', passwordSalt: 'private', passwordHash: 'private' }] };
  await writeFile(path.join(root, 'data/posts.json'), JSON.stringify([record]));
  const reservation = createServer(); reservation.listen(0, '127.0.0.1'); await once(reservation, 'listening');
  const port = reservation.address().port; await new Promise(resolve => reservation.close(resolve));
  async function start() {
    child = spawn(process.execPath, ['server.js'], { cwd: root, env: { PORT: String(port), ANONYMOUS_ID_SECRET: IDENTITY_SECRET }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    await Promise.race([once(child.stdout, 'data'), once(child, 'exit').then(() => { throw new Error('Fixture server did not start'); })]);
  }
  await start();
  const origin = `http://127.0.0.1:${port}`;
  const cookies = [];
  for (let i = 0; i < 3; i++) {
    const response = await fetch(origin + '/api/identity', { method: 'POST', headers: { Origin: origin } });
    assert.equal(response.status, 201); const cookie = parseSetCookie(response.headers.get('Set-Cookie'));
    cookies.push(`${cookie.name}=${cookie.value}`);
  }
  const report = (target, i = 0, source = origin) => fetch(origin + `/api/posts/${postId}${target ? '/comments/' + target : ''}/report`,
    { method: 'POST', headers: { Origin: source, Cookie: cookies[i], 'X-Report-Client': crypto.randomUUID(), 'CF-Connecting-IP': `192.0.2.${i + 1}`, 'X-Forwarded-For': `192.0.2.${i + 1}` } });
  assert.equal((await report(null, 0, 'https://evil.invalid')).status, 403);
  assert.equal((await report(commentId)).status, 201); assert.equal((await report(commentId)).status, 409);
  for (let i = 1; i < 3; i++) {
    const response = await report(commentId, 0);
    assert.equal(response.status, 409); assert.equal((await response.json()).error, '이미 신고한 게시글입니다.');
  }
  const detail = await (await fetch(origin + '/api/posts/' + postId)).json();
  assert.equal(detail.post.comments.length, 1); assert.equal(detail.post.commentCount, 1);
  for (const secret of ['password', 'reportCount', 'reporters', 'hidden']) assert.ok(!JSON.stringify(detail).includes(secret));
  assert.equal((await report(null)).status, 201);
  assert.equal((await report(null, 0)).status, 409);
  const saved = JSON.parse(await readFile(path.join(root, 'data/posts.json'), 'utf8'))[0];
  assert.equal(saved.reportCount, 1); assert.equal(saved.comments[0].reportCount, 1);
  assert.match(saved.reporters[0], /^cookie-report:v1:[a-f0-9]{64}$/);
  assert.equal(saved.reporters.length, 1);
  const exited = once(child, 'exit'); child.kill(); await exited;
  await start();
  for (const target of [null, commentId]) {
    const response = await report(target, 0);
    assert.equal(response.status, 409); assert.equal((await response.json()).error, '이미 신고한 게시글입니다.');
  }
  for (let i = 1; i < 3; i++) assert.equal((await report(commentId, i)).status, 201);
  const commentsHidden = await (await fetch(origin + '/api/posts/' + postId)).json();
  assert.equal(commentsHidden.post.commentCount, 0); assert.deepEqual(commentsHidden.post.comments, []);
  for (let i = 1; i < 3; i++) assert.equal((await report(null, i)).status, 201);
  assert.equal((await fetch(origin + '/api/posts/' + postId)).status, 404);
  assert.deepEqual((await (await fetch(origin + '/api/posts')).json()).posts, []);
  const missing = await fetch(origin + `/api/posts/${postId}/report`, { method: 'POST', headers: { Origin: origin } });
  assert.equal(missing.status, 428); assert.equal((await missing.json()).code, 'ANONYMOUS_ID_REQUIRED');
});
