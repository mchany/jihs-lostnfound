import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { formatBlockDuration } from '../public/js/admin-log-format.js';

const js = readFileSync(new URL('../public/js/admin.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../public/staff728419.html', import.meta.url), 'utf8');
const block = { id: '00000000-0000-4000-8000-000000000001', nickname: '<img src=x onerror=alert(1)>',
  targetType: 'comment', adminId: 'teacher7', createdAt: '2026-10-26T03:00:00Z', duration: 'permanent', expiresAt: null };

function fixture() {
  const nodes = new Map(), calls = [], notices = [];
  function node(tag = 'div') {
    const value = { tag, children: [], dataset: {}, listeners: {}, textContent: '', hidden: false,
      append(...children) { this.children.push(...children); }, replaceChildren(...children) { this.children = children; },
      setAttribute(name, value) { this[name] = value; }, addEventListener(name, handler) { this.listeners[name] = handler; } };
    Object.defineProperty(value, 'innerHTML', { set() { throw new Error('HTML injection'); } });
    return value;
  }
  const $ = id => { if (!nodes.has(id)) nodes.set(id, node()); return nodes.get(id); };
  const context = { $, AbortController, URLSearchParams, blocksController: null, session: true, confirmed: true, confirmations: 0,
    state: { mutation: false, loggingOut: false, blockCursor: null, blockRevision: 0, blocksLoading: false },
    document: { createElement: node, querySelectorAll: () => [] },
    formatDate: value => value, formatBlockDuration,
    storedSession: () => context.session,
    window: { confirm(message) { context.confirmations++; context.confirmationText = message; return context.confirmed; } },
    mutationBusy(value) { context.state.mutation = value; },
    notice(id, message = '', kind = '') { notices.push({ id, message, kind }); },
    showError(error, id) { if (!['SessionEnded', 'AbortError'].includes(error.name)) context.notice(id, error.message, 'error'); },
    async apiJson(path, options) { calls.push({ path, options }); return context.respond(path, options); },
    async respond() { return { blocks: [], nextCursor: null }; }
  };
  runInNewContext(js.slice(js.indexOf('function element('), js.indexOf('function notice('))
    + js.slice(js.indexOf('function operationButton('), js.indexOf('function mutationBusy('))
    + js.slice(js.indexOf('function renderAdminView('), js.indexOf('function renderReport('))
    + js.slice(js.indexOf('function renderUserBlock('), js.indexOf('async function openDetail(')), context);
  return { $, context, calls, notices };
}

test('blocked users tab has its own accessible panel and switching views selects only the requested panel', () => {
  assert.match(html, /id="blocksViewTab"[^>]*aria-controls="blocksPanel"[^>]*data-admin-view="blocks">차단된 유저/);
  assert.match(html, /id="blocksPanel"[^>]*role="tabpanel"[^>]*aria-labelledby="blocksViewTab"[^>]*hidden/);
  const f = fixture(); f.context.renderAdminView('blocks');
  assert.equal(f.$('blocksPanel').hidden, false);
  for (const id of ['postsPanel', 'reportsPanel', 'logsPanel']) assert.equal(f.$(id).hidden, true);
  f.context.renderAdminView('posts'); assert.equal(f.$('blocksPanel').hidden, true);
});

test('blocked cards render author input as text and show duration, issuer, expiry and a release action', () => {
  const f = fixture(); f.context.confirmed = false;
  f.context.renderUserBlock(block);
  const card = f.$('blocksList').children[0];
  assert.equal(card.children.find(child => child.tag === 'h3').textContent, block.nickname);
  assert.ok(card.children.some(child => child.textContent.includes('영구')));
  assert.ok(card.children.some(child => child.textContent.includes('teacher7')));
  assert.ok(card.children.some(child => child.textContent.includes('차단 사유: 기록 없음')));
  const action = card.children.at(-1).children[0];
  assert.equal(action.textContent, '차단 해제'); action.listeners.click();
  assert.equal(f.calls.length, 0); assert.ok(f.context.confirmationText.includes(block.nickname));
});

test('custom duration and multiline block reasons are rendered as text on active block cards', () => {
  const f = fixture();
  const reason = '<script>alert(1)</script>\n반복 도배';
  f.context.renderUserBlock({ ...block, duration: '28d', reason });
  const card = f.$('blocksList').children[0];
  assert.equal(card.children[0].children[0].textContent, '28일 차단 중');
  assert.ok(card.children.some(child => child.textContent === '차단 사유: ' + reason));
});

test('confirmation cancellation sends nothing; repeated release clicks send one bodyless request and refresh the list', async () => {
  const f = fixture(); f.context.confirmed = false;
  await f.context.releaseBlock(block); assert.equal(f.calls.length, 0);
  f.context.confirmed = true;
  let release; const pending = new Promise(resolve => { release = resolve; });
  f.context.respond = async path => { if (path.endsWith('/unblock')) { await pending; return { ok: true }; } return { blocks: [], nextCursor: null }; };
  const first = f.context.releaseBlock(block), second = f.context.releaseBlock(block);
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].path, `/api/admin/blocks/${block.id}/unblock`);
  assert.equal(f.calls[0].options.method, 'POST'); assert.equal(f.calls[0].options.body, undefined);
  assert.equal(f.context.state.mutation, true);
  release(); await first; await second;
  assert.equal(f.calls.length, 2); assert.equal(f.context.state.mutation, false);
  assert.equal(f.$('blocksStatus').textContent, '현재 차단된 이용자가 없어요.');
  assert.equal(f.notices.at(-1).message, '차단을 해제했어요.');
});

test('release failure keeps retry available and signed-out or logging-out pages cannot issue a release', async () => {
  const f = fixture(); f.context.respond = async () => { throw new Error('상태가 변경되었어요.'); };
  await f.context.releaseBlock(block);
  assert.equal(f.context.state.mutation, false); assert.equal(f.notices.at(-1).kind, 'error');
  assert.equal(f.calls.length, 1);
  f.context.session = false; await f.context.releaseBlock(block);
  f.context.session = true; f.context.state.loggingOut = true; await f.context.releaseBlock(block);
  assert.equal(f.calls.length, 1);
});

test('pagination prevents duplicate loads and stale refreshes cannot overwrite a newer block list', async () => {
  const f = fixture(); let finishOld;
  f.context.respond = () => new Promise(resolve => { finishOld = resolve; });
  const old = f.context.loadBlocks();
  f.context.respond = async () => ({ blocks: [block], nextCursor: 'next-cursor' });
  await f.context.loadBlocks();
  finishOld({ blocks: [{ ...block, nickname: 'stale' }], nextCursor: null }); await old;
  assert.equal(f.$('blocksList').children.length, 1);
  assert.equal(f.context.state.blockCursor, 'next-cursor');
  let finishPage; f.context.respond = () => new Promise(resolve => { finishPage = resolve; });
  const more = f.context.loadBlocks(true), duplicate = f.context.loadBlocks(true);
  assert.ok(f.calls.at(-1).path.includes('cursor=next-cursor'));
  const requests = f.calls.length; await duplicate; assert.equal(f.calls.length, requests);
  finishPage({ blocks: [{ ...block, id: 'second' }], nextCursor: null }); await more;
  assert.equal(f.$('blocksList').children.length, 2); assert.equal(f.$('loadMoreBlocks').hidden, true);
  assert.equal(f.$('blocksList')['aria-busy'], 'false');
});

test('failed refresh after successful release keeps its error visible instead of replacing it with a success notice', async () => {
  const f = fixture(); f.context.respond = async path => {
    if (path.endsWith('/unblock')) return { ok: true };
    throw new Error('목록을 불러오지 못했어요.');
  };
  await f.context.releaseBlock(block);
  assert.equal(f.notices.at(-1).kind, 'error');
  assert.equal(f.context.state.mutation, false); assert.equal(f.context.state.blocksLoading, false);
});
