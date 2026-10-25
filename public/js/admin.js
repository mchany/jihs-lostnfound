const SESSION_KEY = 'jihs-admin-session';
const $ = id => document.getElementById(id);
const state = { expiresAt: 0, epoch: 0, revision: 0, cursor: null, status: 'all', query: '', loading: false, mutation: false, detailId: null, forceTarget: null };
let listController, detailController;
const listUrls = new Set(), detailUrls = new Set(), deletionControls = new Set();
const dateFormat = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short' });

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = String(text);
  return node;
}
function notice(id, message = '', kind = '') {
  const node = $(id);
  node.textContent = message;
  node.className = ['notice', kind].filter(Boolean).join(' ');
}
function revoke(urls) { for (const url of urls) URL.revokeObjectURL(url); urls.clear(); }
function storedSession() { try { return sessionStorage.getItem(SESSION_KEY); } catch { return null; } }
function sessionEnded(message = '세션이 만료됐어요. 다시 로그인해 주세요.') {
  try { sessionStorage.removeItem(SESSION_KEY); } catch { /* Stay signed out. */ }
  state.epoch++;
  state.revision++;
  state.expiresAt = 0;
  state.detailId = null;
  state.forceTarget = null;
  state.cursor = null;
  listController?.abort();
  detailController?.abort();
  revoke(listUrls); revoke(detailUrls); deletionControls.clear();
  $('postList').replaceChildren(); $('detailContent').replaceChildren();
  $('adminToken').value = ''; $('adminOtp').value = ''; $('forceText').value = '';
  for (const id of ['detailDialog', 'forceDialog']) if ($(id).open) $(id).close();
  $('workspace').hidden = true; $('loginPanel').hidden = false;
  $('loginButton').disabled = false;
  notice('actionNotice'); notice('loginNotice', message, message ? 'error' : '');
}
function endedError() { return Object.assign(new Error('Session ended'), { name: 'SessionEnded' }); }
function failureMessage(status) {
  if (status === 409) return '숨김 후 7일이 지나야 영구 삭제할 수 있어요. 항목이 변경됐다면 다시 확인해 주세요.';
  if (status === 403) return '요청 출처를 확인할 수 없어요. 같은 사이트에서 다시 접속해 주세요.';
  if (status === 404) return '항목을 찾을 수 없어요. 목록을 새로 불러와 주세요.';
  if (status === 503) return '관리자 기능이 설정되지 않았거나 인증 서비스를 사용할 수 없어요.';
  return '처리하지 못했어요. 잠시 후 다시 시도해 주세요.';
}
async function apiFetch(path, options = {}, login = false) {
  const epoch = state.epoch;
  const headers = new Headers(options.headers);
  if (!login) {
    if (!storedSession() || (state.expiresAt && Date.now() >= state.expiresAt)) {
      sessionEnded(); throw endedError();
    }
    headers.set('Authorization', `Bearer ${storedSession()}`);
  }
  let response;
  try { response = await fetch(path, { ...options, headers, cache: 'no-store', redirect: 'error', credentials: 'same-origin' }); }
  catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new Error('연결하지 못했어요. 네트워크 상태를 확인해 주세요.');
  }
  if (epoch !== state.epoch) throw endedError();
  if (response.status === 401 || response.status === 429) {
    sessionEnded(response.status === 401 ? '토큰 또는 인증 코드를 확인해 주세요.' : '요청이 많아요. 잠시 후 다시 시도해 주세요.');
    throw endedError();
  }
  if (!response.ok) throw new Error(failureMessage(response.status));
  return response;
}
async function apiJson(path, options = {}, login = false) {
  const response = await apiFetch(path, options, login);
  try { return await response.json(); } catch { throw new Error('서버 응답을 읽을 수 없어요. 다시 시도해 주세요.'); }
}
function showError(error, target = 'actionNotice') {
  if (['SessionEnded', 'AbortError'].includes(error.name)) return;
  notice(target, error.message, 'error');
}
function formatDate(value) {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? dateFormat.format(timestamp) : '날짜 정보가 없어요';
}
function setExpiry(value) {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp) || timestamp <= Date.now() || timestamp > Date.now() + 15 * 60 * 1000 + 1000) {
    sessionEnded(); throw endedError();
  }
  state.expiresAt = timestamp;
  $('loginPanel').hidden = true; $('workspace').hidden = false;
  notice('loginNotice'); tick();
}
function tick() {
  if (!state.expiresAt) return;
  const seconds = Math.ceil((state.expiresAt - Date.now()) / 1000);
  if (seconds <= 0) { sessionEnded(); return; }
  $('sessionExpiry').textContent = `${formatDate(new Date(state.expiresAt).toISOString())} 만료 (${Math.floor(seconds / 60)}분 ${seconds % 60}초 남음)`;
  for (const control of deletionControls) {
    if (!control.button.isConnected) { deletionControls.delete(control); continue; }
    updateDeletion(control);
  }
}
function updateDeletion(control) {
  const after = Date.parse(control.target.deletableAfter);
  const allowed = control.target.hidden && Number.isFinite(after) && after <= Date.now();
  control.button.disabled = state.mutation || !allowed;
  control.hint.textContent = allowed ? '영구 삭제하면 되돌릴 수 없어요.'
    : !control.target.hidden ? '숨긴 뒤 7일이 지나야 삭제할 수 있어요.'
      : Number.isFinite(after) ? `${Math.max(1, Math.ceil((after - Date.now()) / 86400000))}일 뒤 삭제할 수 있어요.`
        : '숨김 시각을 확인할 수 없어 삭제할 수 없어요.';
}
function operationButton(label, className, handler) {
  const button = element('button', `button ${className || ''}`, label);
  button.type = 'button'; button.dataset.operation = 'true';
  button.disabled = state.mutation;
  button.addEventListener('click', handler);
  return button;
}
function mutationBusy(busy) {
  state.mutation = busy;
  document.querySelectorAll('button[data-operation]').forEach(button => { button.disabled = busy; });
  for (const control of deletionControls) if (control.button.isConnected) updateDeletion(control);
}
function controls(target) {
  const wrapper = element('div');
  const actions = element('div', 'actions');
  if (target.type === 'post') actions.append(operationButton('상세 보기', '', () => openDetail(target.id)));
  actions.append(operationButton(target.hidden ? '복구' : '숨김', '', () => perform(target, target.hidden ? 'unhide' : 'hide')));
  const remove = operationButton('영구 삭제', 'danger', () => {
    if (remove.disabled) return;
    if (!window.confirm(`“${target.label}”을 영구 삭제할까요?`)) return;
    if (!window.confirm(`“${target.label}”의 삭제를 한 번 더 확인해 주세요. 되돌릴 수 없어요.`)) return;
    perform(target, 'delete');
  });
  actions.append(remove, operationButton('긴급 삭제', 'quiet', () => openForce(target)));
  const hint = element('p', 'delete-hint');
  const control = { button: remove, hint, target };
  deletionControls.add(control); updateDeletion(control);
  wrapper.append(actions, hint); return wrapper;
}
async function loadPhoto(post, box, urls, signal) {
  const filename = /^\/uploads\/([a-f0-9-]+\.(?:jpg|png|webp|gif))$/i.exec(post.photo || '')?.[1];
  if (!filename) { box.textContent = '사진 없음'; return; }
  box.textContent = '사진 불러오는 중';
  const epoch = state.epoch;
  try {
    const response = await apiFetch(`/api/admin/uploads/${encodeURIComponent(filename)}`, { signal });
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(response.headers.get('Content-Type')?.split(';')[0])) throw new Error('Invalid image');
    const blob = await response.blob();
    if (signal?.aborted || epoch !== state.epoch || !box.isConnected) return;
    const url = URL.createObjectURL(blob); urls.add(url);
    const image = element('img'); image.alt = `${post.item || '게시물'} 사진`;
    const release = () => { URL.revokeObjectURL(url); urls.delete(url); };
    image.addEventListener('load', release, { once: true });
    image.addEventListener('error', () => { release(); box.textContent = '사진을 표시할 수 없어요'; }, { once: true });
    image.src = url; box.replaceChildren(image);
  } catch (error) {
    if (!['SessionEnded', 'AbortError'].includes(error.name) && box.isConnected) box.textContent = '사진을 불러올 수 없어요';
  }
}
function renderPost(post) {
  const card = element('article', 'post-card');
  const summary = element('div', 'post-summary');
  const photo = element('div', 'photo-box');
  const content = element('div'); const badges = element('div', 'badges');
  badges.append(element('span', 'badge', post.type === 'found' ? '습득' : '분실'));
  if (post.hidden) badges.append(element('span', 'badge hidden-badge', '숨김'));
  content.append(badges, element('h3', '', post.item), element('p', 'meta', `장소: ${post.location || '정보 없음'}`),
    element('p', 'meta', `작성자: ${post.nickname || '정보 없음'}`),
    element('p', 'meta', `${formatDate(post.createdAt)} / 댓글 ${Number(post.commentCount) || 0}개`));
  summary.append(photo, content); card.append(summary, controls({ ...post, type: 'post', label: post.item }));
  $('postList').append(card);
  void loadPhoto(post, photo, listUrls, listController.signal);
}
async function loadList(append = false) {
  if (append && (state.loading || !state.cursor)) return;
  if (!append) {
    listController?.abort(); listController = new AbortController();
    revoke(listUrls); $('postList').replaceChildren(); state.cursor = null;
  }
  const revision = append ? state.revision : ++state.revision;
  state.loading = true; $('loadMore').disabled = true;
  $('postList').setAttribute('aria-busy', 'true'); $('listStatus').textContent = '불러오는 중이에요';
  const query = new URLSearchParams({ status: state.status, limit: '20' });
  if (state.query) query.set('q', state.query);
  if (append) query.set('cursor', state.cursor);
  try {
    const result = await apiJson(`/api/admin/posts?${query}`, { signal: listController.signal });
    if (revision !== state.revision) return;
    if (!Array.isArray(result.posts)) throw new Error('목록 응답을 확인할 수 없어요.');
    result.posts.forEach(renderPost); state.cursor = result.nextCursor || null;
    const count = $('postList').querySelectorAll('.post-card').length;
    if (!count) $('postList').append(element('p', 'empty-state', '조건에 맞는 게시물이 없어요.'));
    $('listStatus').textContent = `${count}개 표시 중`;
    $('loadMore').hidden = !state.cursor;
  } catch (error) {
    if (revision === state.revision) { showError(error); $('listStatus').textContent = '목록을 불러오지 못했어요'; }
  } finally {
    if (revision === state.revision) { state.loading = false; $('loadMore').disabled = false; $('postList').setAttribute('aria-busy', 'false'); }
  }
}
async function openDetail(id) {
  detailController?.abort(); detailController = new AbortController();
  state.detailId = id; revoke(detailUrls); $('detailContent').replaceChildren(element('p', 'hint', '불러오는 중이에요'));
  if (!$('detailDialog').open) $('detailDialog').showModal();
  try {
    const { post } = await apiJson(`/api/admin/posts/${encodeURIComponent(id)}`, { signal: detailController.signal });
    if (state.detailId !== id || !$('detailDialog').open) return;
    $('detailTitle').textContent = post.item || '게시물 상세';
    const content = $('detailContent'); content.replaceChildren();
    content.append(element('p', 'meta', `장소: ${post.location || '정보 없음'}`), element('p', 'meta', `작성자: ${post.nickname || '정보 없음'} / ${formatDate(post.createdAt)}`));
    if (post.hidden) content.append(element('span', 'badge hidden-badge', '숨김'));
    const photo = element('div', 'photo-box detail-photo'); content.append(photo);
    content.append(element('p', 'detail-text', post.simpleDescription || ''), element('p', 'detail-text', post.detailedDescription || ''));
    content.append(controls({ ...post, type: 'post', label: post.item }));
    const comments = Array.isArray(post.comments) ? post.comments : [];
    content.append(element('h3', 'comment-heading', `댓글 ${comments.length}개`));
    if (!comments.length) content.append(element('p', 'hint', '등록된 댓글이 없어요.'));
    for (const comment of comments) {
      const article = element('article', 'comment');
      article.append(element('p', 'meta', `${comment.nickname || '정보 없음'} / ${formatDate(comment.createdAt)}`));
      if (comment.hidden) article.append(element('span', 'badge hidden-badge', '숨김'));
      article.append(element('p', '', comment.content || ''), controls({ ...comment, type: 'comment', label: `${post.item}의 댓글 (${comment.nickname})` }));
      content.append(article);
    }
    void loadPhoto(post, photo, detailUrls, detailController.signal);
  } catch (error) {
    if (!['SessionEnded', 'AbortError'].includes(error.name) && state.detailId === id) $('detailContent').replaceChildren(element('p', 'notice error', error.message));
  }
}
function openForce(target) {
  state.forceTarget = target; $('forceText').value = ''; $('confirmForce').disabled = true;
  $('forceDescription').textContent = `“${target.label}”을 7일 대기 없이 영구 삭제해요.`;
  $('forceDialog').showModal(); $('forceText').focus();
}
async function perform(target, action) {
  if (state.mutation) return;
  mutationBusy(true); notice('actionNotice');
  const path = `/api/admin/${target.type === 'post' ? 'posts' : 'comments'}/${encodeURIComponent(target.id)}`;
  const detailId = state.detailId;
  try {
    await apiJson(action === 'delete' ? path : action === 'force' ? `${path}?force=1` : `${path}/${action}`, { method: ['delete', 'force'].includes(action) ? 'DELETE' : 'POST' });
    if (target.type === 'post' && ['delete', 'force'].includes(action) && detailId === target.id) $('detailDialog').close();
    await loadList();
    if (storedSession() && $('detailDialog').open && detailId) await openDetail(detailId);
    if (storedSession()) notice('actionNotice', ['delete', 'force'].includes(action) ? '삭제했어요.' : action === 'hide' ? '숨겼어요.' : '복구했어요.', 'success');
  } catch (error) { showError(error); }
  finally { mutationBusy(false); }
}
$('loginForm').addEventListener('submit', async event => {
  event.preventDefault();
  if ($('loginButton').disabled) return;
  let rawToken = $('adminToken').value, rawOtp = $('adminOtp').value;
  const valid = Boolean(rawToken) && /^[0-9]{6}$/.test(rawOtp);
  // Clear on every submission, before any network wait, including failed attempts.
  $('adminToken').value = ''; $('adminOtp').value = '';
  if (!valid) { rawToken = ''; rawOtp = ''; notice('loginNotice', '토큰 또는 인증 코드를 확인해 주세요.', 'error'); return; }
  const headers = new Headers();
  try { headers.set('Authorization', `Bearer ${rawToken}`); headers.set('X-Admin-OTP', rawOtp); }
  catch { notice('loginNotice', '토큰 또는 인증 코드를 확인해 주세요.', 'error'); return; }
  finally { rawToken = ''; rawOtp = ''; }
  $('loginButton').disabled = true; notice('loginNotice', '확인하고 있어요.');
  try {
    const result = await apiJson('/api/admin/login', { method: 'POST', headers }, true);
    if (typeof result.token !== 'string' || result.token.length > 1024) throw new Error('로그인 응답을 확인할 수 없어요.');
    try { sessionStorage.setItem(SESSION_KEY, result.token); } catch { throw new Error('이 브라우저에서는 세션을 저장할 수 없어요. 저장소 설정을 확인해 주세요.'); }
    result.token = '';
    setExpiry(result.expiresAt); await loadList();
  } catch (error) {
    if (!['SessionEnded', 'AbortError'].includes(error.name)) sessionEnded(error.message);
  } finally { $('loginButton').disabled = false; }
});
$('logoutButton').addEventListener('click', () => sessionEnded('로그아웃했어요.'));
$('searchForm').addEventListener('submit', event => { event.preventDefault(); state.query = $('searchQuery').value.trim(); void loadList(); });
document.querySelectorAll('[data-status]').forEach(button => button.addEventListener('click', () => {
  state.status = button.dataset.status;
  document.querySelectorAll('[data-status]').forEach(tab => tab.setAttribute('aria-selected', String(tab === button)));
  $('postList').setAttribute('aria-labelledby', button.id); void loadList();
}));
$('loadMore').addEventListener('click', () => { void loadList(true); });
$('closeDetail').addEventListener('click', () => $('detailDialog').close());
$('detailDialog').addEventListener('close', () => { state.detailId = null; detailController?.abort(); revoke(detailUrls); $('detailContent').replaceChildren(); });
$('cancelForce').addEventListener('click', () => $('forceDialog').close());
$('forceDialog').addEventListener('close', () => { state.forceTarget = null; $('forceText').value = ''; $('confirmForce').disabled = true; });
$('forceText').addEventListener('input', () => { $('confirmForce').disabled = $('forceText').value !== '삭제' || !state.forceTarget || state.mutation; });
$('confirmForce').addEventListener('click', () => {
  if ($('forceText').value !== '삭제' || !state.forceTarget || state.mutation) return;
  const target = state.forceTarget; $('forceText').value = ''; $('forceDialog').close(); void perform(target, 'force');
});
const media = matchMedia('(prefers-color-scheme: dark)');
function theme(dark) { document.documentElement.dataset.theme = dark ? 'dark' : 'light'; $('themeButton').setAttribute('aria-pressed', String(dark)); $('themeButton').textContent = dark ? '라이트 모드' : '다크 모드'; }
theme(media.matches);
$('themeButton').addEventListener('click', () => theme(document.documentElement.dataset.theme !== 'dark'));
media.addEventListener('change', event => theme(event.matches));
document.addEventListener('visibilitychange', tick);
window.addEventListener('pagehide', () => { $('adminToken').value = ''; $('adminOtp').value = ''; revoke(listUrls); revoke(detailUrls); });
setInterval(tick, 1000);
async function bootstrap() {
  $('loginButton').disabled = false;
  if (!storedSession()) return;
  try { const session = await apiJson('/api/admin/session'); setExpiry(session.expiresAt); await loadList(); }
  catch (error) { if (error.name !== 'SessionEnded') sessionEnded(error.message); }
}
void bootstrap();
