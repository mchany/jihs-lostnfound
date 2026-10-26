import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const flush = () => new Promise(setImmediate);
function element() {
  return { hidden: false, disabled: false, value: '', style: {}, dataset: {}, listeners: {},
    classList: { toggle() {} }, addEventListener(name, listener) { this.listeners[name] = listener; },
    replaceChildren() {}, reset() {}, showModal() {}, closest() { return this; } };
}
function widgets() {
  const rendered = [], removed = [], reset = [];
  const api = {
    render(container, options) { const id = String(rendered.length); rendered.push({ container, options, token: '' }); return id; },
    remove(id) { removed.push(id); },
    reset(id) { reset.push(id); rendered[Number(id)].token = ''; },
    getResponse(id) { return rendered[Number(id)].token; }
  };
  const solve = (index, token) => { rendered[index].token = token; rendered[index].options.callback(token); };
  return { api, rendered, removed, reset, solve };
}

test('comment widgets stay compact, independent, disabled until verified, and recover after expiration or errors', async () => {
  const nodes = new Map();
  const get = id => { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); };
  const w = widgets();
  let enabled = true;
  const context = { document: { getElementById: get }, window: { turnstile: w.api },
    getPublicConfig: async () => ({ turnstileSiteKey: 'test-only', turnstileEnabled: enabled }) };
  const source = readFileSync(new URL('../public/js/comment-turnstile.js', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace('export function', 'function');
  runInNewContext(source + '\nglobalThis.create = commentTurnstile;', context);
  const createButton = element(), editButton = element();
  const create = context.create('create', 'comment_create', createButton);
  const edit = context.create('edit', 'comment_update', editButton);
  await create.initialize();
  await edit.initialize();
  assert.ok(createButton.disabled && editButton.disabled);
  assert.deepEqual(w.rendered.map(w => w.options.size), ['compact', 'compact']);
  assert.deepEqual(w.rendered.map(w => w.options.action), ['comment_create', 'comment_update']);
  assert.throws(() => create.getToken());
  w.solve(0, 'create-token');
  assert.equal(create.getToken(), 'create-token');
  assert.equal(createButton.disabled, false);
  assert.equal(editButton.disabled, true);
  create.setSubmitting(true);
  assert.equal(createButton.disabled, true);
  create.reset();
  create.setSubmitting(false);
  assert.equal(createButton.disabled, true);
  assert.deepEqual(w.reset, ['0']);
  w.solve(1, 'edit-token');
  assert.equal(edit.getToken(), 'edit-token');
  for (const callback of ['expired-callback', 'error-callback', 'timeout-callback']) {
    w.rendered[1].options[callback]();
    assert.equal(editButton.disabled, true);
    assert.equal(get('editRetry').hidden, false);
    assert.throws(() => edit.getToken());
    w.solve(1, 'fresh-edit-token');
  }
  edit.destroy();
  assert.equal(get('editField').hidden, true);
  assert.equal(editButton.disabled, false); // The same dialog also supports deletion.
  w.solve(1, 'stale-callback');
  assert.throws(() => edit.getToken());
  enabled = false;
  await create.initialize(true);
  assert.equal(createButton.disabled, true);
  assert.equal(get('createRetry').hidden, false);
  enabled = true;
  get('createRetry').listeners.click();
  await flush();
  assert.equal(w.rendered.at(-1).options.size, 'compact');
});

test('closing a comment editor while loading prevents a late widget render', async () => {
  let resolveConfig;
  const w = widgets(), nodes = new Map();
  const get = id => { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); };
  const context = { document: { getElementById: get }, window: { turnstile: w.api },
    getPublicConfig: () => new Promise(resolve => { resolveConfig = resolve; }) };
  const source = readFileSync(new URL('../public/js/comment-turnstile.js', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace('export function', 'function');
  runInNewContext(source + '\nglobalThis.create = commentTurnstile;', context);
  const challenge = context.create('edit', 'comment_update', element());
  const pending = challenge.initialize();
  challenge.destroy();
  resolveConfig({ turnstileEnabled: true, turnstileSiteKey: 'test-only' });
  await pending;
  assert.equal(w.rendered.length, 0);
});

test('post editing renders post_update, requires verification, sends the token and resets it after a failed save', async () => {
  const nodes = new Map();
  const $ = id => { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); };
  const w = widgets(), submissions = [];
  const values = { type: 'lost', item: '[TEST] item', location: '[TEST] room', eventDate: '2026-10-26',
    nickname: '[TEST] author', password: 'test-password', simpleDescription: '[TEST] description' };
  const context = { $, $$: () => [], window: { turnstile: w.api, matchMedia: () => ({ matches: false }) },
    FormData: class { get(key) { return values[key]; } },
    getPublicConfig: async () => ({ turnstileEnabled: true, turnstileSiteKey: 'test-only' }) };
  const source = readFileSync(new URL('../public/js/post-form.js', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replaceAll('export function', 'function');
  runInNewContext(source + '\nglobalThis.editor = openPostEditor; globalThis.init = initPostForm;', context);
  context.init(async (payload, id) => { submissions.push({ payload, id }); throw new Error('test save failed'); });
  context.editor({ ...values, id: 'test-post' }, values.password);
  await flush();
  assert.equal($('#turnstileField').hidden, false);
  assert.equal($('#submitPost').disabled, true);
  assert.equal(w.rendered[0].options.action, 'post_update');
  const submit = () => $('#postForm').listeners.submit({ preventDefault() {} });
  await submit();
  assert.equal(submissions.length, 0);
  w.solve(0, 'edit-token');
  assert.equal($('#submitPost').disabled, false);
  await submit();
  assert.equal(submissions.length, 1);
  assert.equal(submissions[0].id, 'test-post');
  assert.equal(submissions[0].payload.turnstileToken, 'edit-token');
  assert.equal($('#submitPost').disabled, true);
  assert.deepEqual(w.reset.slice(-1), ['0']);
});
