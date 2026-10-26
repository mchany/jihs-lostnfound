import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, copyFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { parseSetCookie } from 'cookie';
import { copyIdentitySupport } from './identity-fixture.mjs';

test('local HTTP issues and confirms cookies, preserves identity across restart and keeps unrelated APIs available without the secret', { timeout: 15000 }, async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'jihs-identity-test-'));
  let child;
  async function stop() {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit'); child.kill(); await exited;
    }
  }
  t.after(async () => {
    await stop();
    assert.ok(path.resolve(root).startsWith(path.resolve(tmpdir()) + path.sep + 'jihs-identity-test-'));
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(path.join(root, 'data')); await copyIdentitySupport(root);
  for (const file of ['server.js', 'server/storage.js', 'server/security.js', 'server/validation.js', 'server/password-attempts.js']) {
    await copyFile(new URL('../' + file, import.meta.url), path.join(root, file));
  }
  await writeFile(path.join(root, 'package.json'), '{"type":"module"}');
  const reservation = createServer(); reservation.listen(0, '127.0.0.1'); await once(reservation, 'listening');
  const port = reservation.address().port; await new Promise(resolve => reservation.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  async function start(configured = true) {
    child = spawn(process.execPath, ['server.js'], { cwd: root,
      env: { PORT: String(port), ...(configured ? { ANONYMOUS_ID_SECRET: 'test-anonymous-cookie-local-key-not-a-secret' } : {}) },
      stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    await Promise.race([once(child.stdout, 'data'), once(child, 'exit').then(() => { throw new Error('Fixture server did not start'); })]);
  }
  await start();
  const call = cookie => fetch(origin + '/api/identity', { method: 'POST', headers: { Origin: origin, ...(cookie ? { Cookie: cookie } : {}) } });
  const first = await call(); assert.equal(first.status, 201);
  const cookie = parseSetCookie(first.headers.get('Set-Cookie'));
  assert.equal(cookie.name, 'jihs-anon-dev'); assert.equal(cookie.httpOnly, true);
  assert.ok(!cookie.secure); assert.equal(cookie.sameSite, 'strict');
  const stored = `${cookie.name}=${cookie.value}`;
  const confirmed = await call(stored); assert.equal(confirmed.status, 200); assert.equal((await confirmed.json()).confirmed, true);
  assert.equal(confirmed.headers.get('Set-Cookie'), null);
  await stop(); await start();
  const restarted = await call(stored); assert.equal((await restarted.json()).confirmed, true);
  assert.equal(restarted.headers.get('Set-Cookie'), null);
  assert.equal((await fetch(origin + '/api/identity')).status, 405);
  assert.equal((await fetch(origin + '/api/identity', { method: 'POST', headers: { Origin: 'https://evil.invalid' } })).status, 403);
  await stop(); await start(false);
  assert.equal((await call()).status, 503);
  assert.deepEqual((await (await fetch(origin + '/api/posts')).json()).posts, []);
});
