import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

function apiContext(fetch, challenge) {
  const source = readFileSync(new URL('../public/js/api.js', import.meta.url), 'utf8')
    .replace("const { requestPasswordChallenge } = await import('./password-challenge.js');", '')
    .replaceAll('export const ', 'const ');
  const context = { fetch, requestPasswordChallenge: challenge };
  runInNewContext(source + ';globalThis.send = request;', context);
  return context;
}
test('adaptive UI retries once with an independent password token while preserving the original method and write token', async () => {
  const requests = [];
  let prompts = 0;
  const context = apiContext(async (path, options) => {
    requests.push({ path, options, body: JSON.parse(options.body) });
    return requests.length === 1 ? Response.json({ code: 'PASSWORD_CHALLENGE_REQUIRED' }, { status: 403 })
      : Response.json({ ok: true });
  }, async () => { prompts++; return 'single-use-password-token'; });
  await context.send('/posts/test/comments/test', { method: 'PUT', body: JSON.stringify({
    password: '1234', nickname: 'author', content: 'edit', turnstileToken: 'existing-comment-update-token' }) });
  assert.equal(requests.length, 2); assert.equal(prompts, 1);
  assert.equal(requests[1].options.method, 'PUT');
  assert.deepEqual(requests[1].body, { password: '1234', nickname: 'author', content: 'edit',
    turnstileToken: 'existing-comment-update-token', passwordTurnstileToken: 'single-use-password-token' });
  assert.ok(!('passwordTurnstileToken' in requests[0].body));
});

test('cancellation never retries; invalid challenge does not loop; 429 preserves Retry-After without prompting', async () => {
  let calls = 0, prompts = 0;
  const context = apiContext(async () => { calls++; return Response.json({ code: 'PASSWORD_CHALLENGE_REQUIRED' }, { status: 403 }); },
    async () => { throw new Error('cancelled'); });
  await assert.rejects(context.send('/posts/test', { method: 'DELETE', body: '{}' }), /cancelled/);
  assert.equal(calls, 1);
  context.requestPasswordChallenge = async () => { prompts++; return 'bad'; };
  await assert.rejects(context.send('/posts/test', { method: 'DELETE', body: '{}' }), e => e.code === 'PASSWORD_CHALLENGE_REQUIRED');
  assert.equal(calls, 3); assert.equal(prompts, 1);
  context.fetch = async () => Response.json({ error: '이 글의 비밀번호를 여러 번 확인했어요. 2분 후 다시 시도해 주세요.',
    code: 'PASSWORD_RATE_LIMITED', retryAfter: 90 }, { status: 429, headers: { 'Retry-After': '90' } });
  await assert.rejects(context.send('/posts/test', { method: 'DELETE', body: '{}' }),
    e => e.status === 429 && e.retryAfter === 90 && e.message.includes('2분'));
  assert.equal(prompts, 1);
});

test('password challenge lifecycle uses one widget controller, fresh tokens, cancellation and no concurrent token sharing', async () => {
  const nodes = new Map();
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, { listeners: new Map(), open: false,
      addEventListener(name, listener) { this.listeners.set(name, listener); },
      removeEventListener(name, listener) { if (this.listeners.get(name) === listener) this.listeners.delete(name); },
      showModal() { this.open = true; }, close() { this.open = false; } });
    return nodes.get(id);
  };
  let created = 0, initialized = 0, destroyed = 0, token = '';
  const context = { document: { getElementById: get }, window: get('window'),
    commentTurnstile(prefix, action) {
      assert.equal(prefix, 'passwordChallenge'); assert.equal(action, 'password_check'); created++;
      return { initialize() { initialized++; token = ''; }, destroy() { destroyed++; token = ''; },
        getToken() { if (!token) throw new Error('not verified'); return token; } };
    } };
  const source = readFileSync(new URL('../public/js/password-challenge.js', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace('export function', 'function');
  runInNewContext(source + ';globalThis.prompt = requestPasswordChallenge;', context);
  const first = context.prompt();
  await assert.rejects(context.prompt(), /진행 중/);
  get('passwordChallengeForm').listeners.get('submit')({ preventDefault() {} });
  assert.equal(get('passwordChallengeDialog').open, true);
  token = 'fresh-one';
  get('passwordChallengeForm').listeners.get('submit')({ preventDefault() {} });
  assert.equal(await first, 'fresh-one');
  const second = context.prompt();
  get('passwordChallengeDialog').listeners.get('close')();
  await assert.rejects(second, /취소/);
  const third = context.prompt(); token = 'fresh-three';
  get('passwordChallengeForm').listeners.get('submit')({ preventDefault() {} });
  assert.equal(await third, 'fresh-three');
  assert.equal(created, 1); assert.equal(initialized, 3); assert.equal(destroyed, 3);
});
