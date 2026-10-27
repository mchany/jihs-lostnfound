import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const js = readFileSync(new URL('../public/js/admin.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../public/staff728419.html', import.meta.url), 'utf8');

function fixture() {
  const nodes = new Map(), requests = [];
  function element(tag, className, text) {
    return { tag, className, text, children: [], dataset: {}, listeners: {}, value: '',
      append(...nodes) { this.children.push(...nodes); }, setAttribute(name, value) { this[name] = value; },
      addEventListener(type, handler) { this.listeners[type] = handler; },
      showModal() { this.open = true; }, close() { this.open = false; this.listeners.close?.(); }, focus() { this.focused = true; } };
  }
  const $ = id => { if (!nodes.has(id)) nodes.set(id, element('div')); return nodes.get(id); };
  const context = { $, state: { mutation: false }, element, formatDate: x => x,
    operationButton(label, className, handler) { const button = element('button', className, label); button.handler = handler; return button; },
    perform(...args) { requests.push(args); } };
  const source = js.slice(js.indexOf('function authorLine('), js.indexOf('function controls('))
    + js.slice(js.indexOf("$('cancelBlock').addEventListener"), js.indexOf("$('cancelForce').addEventListener"));
  runInNewContext(source + ';globalThis.author = authorLine;', context);
  return { $, context, requests, button(target) { return context.author(target).children.find(node => node.tag === 'button'); } };
}

test('post, detail, comment and report authors have accessible block buttons; the dialog offers exactly the requested durations', () => {
  assert.match(html, /id="blockDialog"[^>]*aria-labelledby="blockTitle"/);
  const select = /<select id="blockDuration"[^>]*>([\s\S]*?)<\/select>/.exec(html)[1];
  assert.deepEqual([...select.matchAll(/value="([^"]+)"/g)].map(m => m[1]), ['days', 'permanent']);
  assert.ok(html.includes('id="blockDays"') && html.includes('id="blockReason"') && html.includes('익명 쿠키') && !html.includes('같은 공용 IP'));
  assert.ok(js.includes("authorLine({ ...post, type: 'post' }, '작성자: ')") && js.includes("authorLine({ ...comment, type: 'comment' })") && js.includes('authorLine(report)'));
  assert.ok(!/\s(?:on[a-z]+|style)\s*=/i.test(html));
});

test('cancel and Escape close without a request; confirm sends each selected duration once despite repeated clicks', () => {
  const target = { id: 'fixture', type: 'comment', nickname: '<script>test</script>', canBlock: true };
  const f = fixture(), button = f.button(target);
  assert.equal(button['aria-label'], target.nickname + ' 차단');
  button.handler(); assert.equal(f.$('blockDuration').value, 'days');
  assert.ok(f.$('blockDescription').textContent.includes(target.nickname));
  f.$('cancelBlock').listeners.click(); assert.equal(f.requests.length, 0);
  button.handler(); f.$('blockDialog').close(); assert.equal(f.requests.length, 0);
  for (const duration of ['3d', '28d', 'permanent']) {
    button.handler(); f.$('blockDuration').value = duration === 'permanent' ? 'permanent' : 'days';
    f.$('blockDays').value = duration.slice(0, -1); f.$('blockReason').value = '  반복 도배  ';
    f.$('confirmBlock').listeners.click(); f.$('confirmBlock').listeners.click();
    assert.deepEqual(f.requests.at(-1), [target, 'block', duration, '반복 도배']);
  }
  assert.equal(f.requests.length, 3);
});

test('legacy authors stay disabled across busy-state changes and a pending mutation cannot open another block', () => {
  const f = fixture(), old = f.button({ canBlock: false, nickname: 'legacy' });
  assert.equal(old.disabled, true); assert.equal(old.dataset.unavailable, 'true');
  old.handler(); assert.equal(f.$('blockDialog').open, undefined);
  const button = f.button({ canBlock: true, nickname: 'new' });
  f.context.state.mutation = true; button.handler(); assert.equal(f.$('blockDialog').open, undefined);
  assert.ok(js.includes("button.disabled = busy || button.dataset.unavailable === 'true'"));
});

test('invalid days and missing, oversized or invalid reasons keep the dialog open without a request; permanent ignores days', () => {
  const f = fixture(), button = f.button({ id: 'fixture', type: 'post', nickname: 'author', canBlock: true });
  for (const days of ['', '0', '-1', '1.5', '1e2', '01', '36501']) {
    button.handler(); f.$('blockDays').value = days; f.$('blockReason').value = '반복 도배';
    f.$('confirmBlock').listeners.click();
    assert.equal(f.requests.length, 0); assert.equal(f.$('blockDialog').open, true);
    assert.ok(f.$('blockNotice').textContent.includes('정수'));
  }
  for (const reason of ['', ' \n\t ', 'a'.repeat(501), 'bad\u0000reason']) {
    button.handler(); f.$('blockReason').value = reason; f.$('confirmBlock').listeners.click();
    assert.equal(f.requests.length, 0); assert.equal(f.$('blockDialog').open, true);
    assert.ok(f.$('blockNotice').textContent.includes('사유'));
  }
  f.$('blockDuration').value = 'permanent'; f.$('blockDuration').listeners.change();
  assert.equal(f.$('blockDaysField').hidden, true); assert.equal(f.$('blockDays').disabled, true);
  assert.equal(f.$('blockDays').required, false);
  f.$('blockDays').value = ''; f.$('blockReason').value = '지속적인 악용';
  f.$('confirmBlock').listeners.click(); assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0][2], 'permanent'); assert.equal(f.requests[0][3], '지속적인 악용');
  button.handler(); assert.equal(f.$('blockDaysField').hidden, false);
  assert.equal(f.$('blockDays').value, '1'); assert.equal(f.$('blockReason').value, '');
});

test('block requests serialize duration and reason and the existing mutation guard rejects concurrent submissions', async () => {
  let release;
  const pending = new Promise(resolve => { release = resolve; }), calls = [];
  const nodes = { detailDialog: { open: false, close() {} } };
  const context = { state: { mutation: false, detailId: null }, $: id => nodes[id],
    mutationBusy(value) { context.state.mutation = value; }, notice() {}, storedSession: () => true,
    async apiJson(path, options) { calls.push({ path, options }); await pending; return { ok: true }; },
    async loadList() {}, showError(error) { throw error; } };
  runInNewContext(js.slice(js.indexOf('async function perform('), js.indexOf('async function acceptSession(')) + ';globalThis.submit = perform;', context);
  const target = { type: 'comment', id: 'test-comment' };
  const first = context.submit(target, 'block', '28d', '반복 도배'); const second = context.submit(target, 'block', 'permanent');
  assert.equal(calls.length, 1); assert.equal(calls[0].path, '/api/admin/comments/test-comment/block');
  assert.equal(calls[0].options.method, 'POST'); assert.deepEqual(JSON.parse(calls[0].options.body), { duration: '28d', reason: '반복 도배' });
  release(); await first; await second; assert.equal(context.state.mutation, false);
});
