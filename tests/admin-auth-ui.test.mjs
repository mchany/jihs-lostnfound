import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { runInNewContext } from 'node:vm';

const js = fs.readFileSync(new URL('../public/js/admin.js', import.meta.url), 'utf8');
const html = fs.readFileSync(new URL('../public/staff728419.html', import.meta.url), 'utf8');

function fixture() {
  const nodes = new Map();
  const stored = new Map();
  const requests = [];
  const $ = id => {
    if (!nodes.has(id)) nodes.set(id, { value: '', disabled: false, listeners: {},
      addEventListener(type, handler) { this.listeners[type] = handler; } });
    return nodes.get(id);
  };
  const context = { $, state: {}, authController: null, registrationToken: '', registrationExpiresAt: 0,
    SESSION_KEY: 'jihs-admin-session', Headers, AbortController, Date,
    sessionStorage: { setItem(key, value) { stored.set(key, value); } },
    clearAuthInputs() { for (const node of nodes.values()) node.value = ''; },
    authBusy() {}, notice() {}, showError(error) { throw error; },
    setExpiry(expiresAt, adminId) { context.state.adminId = adminId; },
    renderAuth(view) { context.state.view = view; }, switchAuth() {}, tick() {}, async loadList() {},
    document: { querySelectorAll() { return []; } },
    async apiJson(path, options) {
      requests.push({ path, headers: options.headers, body: options.body });
      if (path.endsWith('/start')) return { registrationToken: 'reg.ui-test-placeholder', expiresAt: new Date(Date.now() + 300000).toISOString() };
      return { token: 'ui-test-session-placeholder', adminId: 'teacher7', expiresAt: new Date(Date.now() + 900000).toISOString() };
    }
  };
  const source = js.slice(js.indexOf('async function acceptSession('), js.indexOf("$('logoutButton').addEventListener"));
  runInNewContext(source, context);
  return { $, stored, requests, context, submit: id => $(id).listeners.submit({ preventDefault() {} }) };
}

test('default login form and hidden two-stage registration use the required credential fields', () => {
  assert.match(html, /id="loginForm"[^>]*>/);
  assert.ok(!/id="loginForm"[^>]*\bhidden\b/.test(html));
  assert.match(html, /id="registrationTokenForm"[^>]*\bhidden\b/);
  assert.match(html, /id="registrationAccountForm"[^>]*\bhidden\b/);
  for (const id of ['adminId', 'adminPassword', 'adminOtp', 'adminToken', 'registerOtp', 'newAdminId', 'newAdminPassword', 'newAdminPasswordConfirm']) {
    assert.ok(html.includes(`id="${id}"`));
  }
  assert.ok(html.includes('새로 등록'));
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|localStorage|console\./.test(js));
});

test('ID login sends password only in its request and stores only the returned session token', async () => {
  const f = fixture();
  f.$('adminId').value = 'teacher7';
  f.$('adminPassword').value = 'ui-test-password-phrase';
  f.$('adminOtp').value = '081804'; // Public RFC vector code, never a production OTP.
  await f.submit('loginForm');
  assert.equal(f.requests[0].path, '/api/admin/login');
  assert.deepEqual(JSON.parse(f.requests[0].body), { id: 'teacher7', password: 'ui-test-password-phrase' });
  assert.equal(f.requests[0].headers.get('X-Admin-OTP'), '081804');
  assert.equal(f.requests[0].headers.get('Authorization'), null);
  assert.ok([...f.stored.entries()].every(([key, value]) => key === 'jihs-admin-session' && value === 'ui-test-session-placeholder'));
  assert.equal(f.stored.size, 1);
  assert.ok(['adminId', 'adminPassword', 'adminOtp'].every(id => f.$(id).value === ''));
  assert.equal(f.context.state.adminId, 'teacher7');
});

test('registration keeps its temporary grant in memory, clears both factors and stores only the final session', async () => {
  const f = fixture();
  f.$('adminToken').value = 'ui-test-placeholder';
  f.$('registerOtp').value = '081804';
  await f.submit('registrationTokenForm');
  assert.equal(f.requests[0].headers.get('Authorization'), 'Bearer ui-test-placeholder');
  assert.equal(f.requests[0].headers.get('X-Admin-OTP'), '081804');
  assert.equal(f.stored.size, 0);
  assert.equal(f.context.state.view, 'account');
  assert.equal(f.$('adminToken').value, '');
  assert.equal(f.$('registerOtp').value, '');
  f.$('newAdminId').value = 'teacher7';
  f.$('newAdminPassword').value = 'ui-test-password-phrase';
  f.$('newAdminPasswordConfirm').value = 'ui-test-password-phrase';
  await f.submit('registrationAccountForm');
  assert.equal(f.requests[1].headers.get('Authorization'), 'Bearer reg.ui-test-placeholder');
  assert.equal(f.stored.size, 1);
  assert.equal(f.stored.get('jihs-admin-session'), 'ui-test-session-placeholder');
  assert.ok(['newAdminId', 'newAdminPassword', 'newAdminPasswordConfirm'].every(id => f.$(id).value === ''));
});

test('logout waits for the server request and then clears the local session', async () => {
  const f = fixture();
  f.stored.set('jihs-admin-session', 'ui-test-session-placeholder');
  let finish;
  f.context.apiJson = (path, options) => {
    f.requests.push({ path, method: options.method });
    return new Promise(resolve => { finish = resolve; });
  };
  f.context.sessionEnded = message => { f.stored.clear(); f.context.state.ended = message; };
  runInNewContext(js.slice(js.indexOf("$('logoutButton').addEventListener"), js.indexOf("$('searchForm').addEventListener")), f.context);
  const pending = f.$('logoutButton').listeners.click();
  assert.equal(f.$('logoutButton').disabled, true);
  assert.equal(f.requests[0].path, '/api/admin/logout');
  assert.equal(f.requests[0].method, 'POST');
  finish({ ok: true }); await pending;
  assert.equal(f.stored.size, 0); assert.equal(f.context.state.ended, '로그아웃했어요.');
});

test('a network failure during logout still clears local credentials and explains the missing server confirmation', async () => {
  const f = fixture();
  f.stored.set('jihs-admin-session', 'ui-test-session-placeholder');
  f.context.apiJson = async () => { throw new Error('UI test network failure'); };
  f.context.sessionEnded = message => { f.stored.clear(); f.context.state.ended = message; };
  runInNewContext(js.slice(js.indexOf("$('logoutButton').addEventListener"), js.indexOf("$('searchForm').addEventListener")), f.context);
  await f.$('logoutButton').listeners.click();
  assert.equal(f.stored.size, 0);
  assert.ok(f.context.state.ended.includes('서버의 로그아웃 기록을 확인하지 못했어요.'));
});
