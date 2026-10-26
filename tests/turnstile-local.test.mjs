import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import crypto from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { hashPassword, verifyPassword } from '../server/security.js';
import { validatePost, validateComment, validateCommentCredentials } from '../server/validation.js';
import { checkContentPassword, memoryPasswordAttemptStore } from '../server/password-attempts.js';

test('local Node handlers enforce action/host/token verification on all three new surfaces before storage', async () => {
  const source = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  const security = source.slice(source.indexOf('async function checkPassword'), source.indexOf('function serveStatic'));
  const route = source.slice(source.indexOf('async function route'), source.indexOf('const server = http.createServer'));
  const credentials = await hashPassword('test-password');
  const post = { id: crypto.randomUUID(), ...credentials };
  const comment = { id: crypto.randomUUID(), nickname: '[TEST] author', ...credentials };
  let writes = 0;
  let action = '';
  let hostname = 'localhost';
  const used = new Set();
  const context = { crypto, URL, Buffer, AbortController, setTimeout, clearTimeout, MAX_BODY_BYTES: 8 * 1024 * 1024,
    process: { env: { TURNSTILE_SECRET_KEY: 'test-only' } },
    checkContentPassword, requirePasswordIdentity: async () => crypto.randomBytes(32).toString('base64url'), Request,
    passwordAttempts: memoryPasswordAttemptStore(), localRateSecret: 'test-local-rate-limit-key-not-a-secret',
    validatePost, validateComment, validateCommentCredentials, hashPassword, verifyPassword,
    findPost: async () => post, findComment: async () => comment,
    appendComment: async () => { writes++; return [comment]; },
    replaceComment: async () => { writes++; return [comment]; },
    replacePost: async () => { writes++; }, visiblePosts: async () => [], publicPost: value => value, publicComment: value => value,
    savePhoto: async () => { writes++; return ''; }, removePhoto: async () => { writes++; },
    send: (res, status, body) => { res.status = status; res.body = body; },
    fail: (res, status, error) => { res.status = status; res.body = { error }; },
    fetch: async (_url, options) => {
      const { response } = JSON.parse(options.body);
      const success = !used.has(response);
      used.add(response);
      return Response.json({ success, action, hostname });
    } };
  runInNewContext(security + route + '\nglobalThis.handle = route;', context);
  for (const expectedAction of ['post_update', 'comment_create', 'comment_update']) {
    const method = expectedAction === 'comment_create' ? 'POST' : 'PUT';
    const url = '/api/posts/' + post.id + (expectedAction === 'post_update' ? '' : '/comments' + (method === 'PUT' ? '/' + comment.id : ''));
    const body = expectedAction === 'post_update' ? { type: 'lost', item: '[TEST] item', location: '[TEST] room',
      eventDate: '2026-10-26', simpleDescription: '[TEST] text', nickname: comment.nickname, password: 'test-password', photo: 'data:image/png;base64,AQID' }
      : { nickname: comment.nickname, password: 'test-password', content: '[TEST] text' };
    async function send(token) {
      const req = Readable.from([Buffer.from(JSON.stringify({ ...body, turnstileToken: token }))]);
      Object.assign(req, { url, method, headers: { host: 'localhost' }, socket: { remoteAddress: '127.0.0.1' } });
      const res = {};
      await context.handle(req, res);
      return res.status;
    }
    const before = writes;
    assert.equal(await send(undefined), 403);
    action = 'post_create';
    assert.equal(await send(crypto.randomUUID()), 403);
    action = expectedAction;
    hostname = 'other.invalid';
    assert.equal(await send(crypto.randomUUID()), 403);
    assert.equal(writes, before);
    hostname = 'localhost';
    const token = crypto.randomUUID();
    assert.equal(await send(token), method === 'POST' ? 201 : 200);
    assert.ok(writes > before);
    const saved = writes;
    assert.equal(await send(token), 403);
    assert.equal(writes, saved);
  }
});
