import { formatAdminLog, formatBlockDuration } from './admin-log-format.js';

const SESSION_KEY = 'jihs-admin-session';
const $ = id => document.getElementById(id);
const state = { expiresAt: 0, epoch: 0, revision: 0, cursor: null, status: 'all', query: '', loading: false, mutation: false, detailId: null, forceTarget: null, adminId: '', authView: 'login' };
let listController, detailController, authController, logsController, reportsController, blocksController;
Object.assign(state, { view: 'posts', logCursor: null, logCategory: 'all', logRevision: 0, logsLoading: false, loggingOut: false });
Object.assign(state, { reportCursor: null, reportType: 'all', reportRevision: 0, reportsLoading: false });
Object.assign(state, { blockCursor: null, blockRevision: 0, blocksLoading: false });
// A registration grant lives only in this page's memory, never in storage/DOM.
let registrationToken = '', registrationExpiresAt = 0;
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
function clearAuthInputs() {
  for (const id of ['adminId', 'adminPassword', 'adminOtp', 'adminToken', 'registerOtp',
    'newAdminId', 'newAdminPassword', 'newAdminPasswordConfirm']) $(id).value = '';
}
function authBusy(busy) {
  for (const id of ['loginButton', 'verifyRegistrationButton', 'saveAccountButton']) $(id).disabled = busy;
}
function renderAuth(view) {
  state.authView = view;
  $('loginForm').hidden = view !== 'login';
  $('registerEntry').hidden = view !== 'login';
  $('registrationTokenForm').hidden = view !== 'register';
  $('registrationAccountForm').hidden = view !== 'account';
  $('loginTitle').textContent = view === 'login' ? '관리자 로그인' : view === 'register' ? '새 관리자 등록' : '아이디와 비밀번호 설정';
  $('authIntro').textContent = view === 'login' ? '아이디, 비밀번호와 인증 앱의 코드를 입력해 주세요.'
    : view === 'register' ? '발급받은 토큰과 인증 코드로 먼저 확인해요.' : '앞으로 로그인할 아이디와 비밀번호를 정해 주세요.';
}
function switchAuth(view) {
  authController?.abort(); state.epoch++;
  registrationToken = ''; registrationExpiresAt = 0;
  clearAuthInputs(); authBusy(false); renderAuth(view); notice('loginNotice');
}
function sessionEnded(message = '세션이 만료됐어요. 다시 로그인해 주세요.', kind = 'error') {
  try { sessionStorage.removeItem(SESSION_KEY); } catch { /* Stay signed out. */ }
  state.epoch++;
  state.revision++;
  state.expiresAt = 0;
  state.detailId = null;
  state.forceTarget = null;
  state.cursor = null;
  state.logCursor = null; state.logRevision++; state.logsLoading = false;
  state.reportCursor = null; state.reportRevision++; state.reportsLoading = false;
  state.blockCursor = null; state.blockRevision++; state.blocksLoading = false;
  blocksController?.abort(); $('blocksList').replaceChildren(); notice('blocksNotice'); $('blocksStatus').textContent = '';
  reportsController?.abort(); $('reportList').replaceChildren(); notice('reportNotice'); $('reportStatus').textContent = '';
  listController?.abort();
  detailController?.abort();
  logsController?.abort(); $('activityLog').replaceChildren(); notice('logNotice'); $('logStatus').textContent = '';
  revoke(listUrls); revoke(detailUrls); deletionControls.clear();
  $('postList').replaceChildren(); $('detailContent').replaceChildren();
  authController?.abort(); registrationToken = ''; registrationExpiresAt = 0;
  clearAuthInputs(); $('forceText').value = ''; state.adminId = ''; $('currentAdminId').textContent = '';
  state.blockTarget = null;
  for (const id of ['detailDialog', 'forceDialog', 'blockDialog']) if ($(id).open) $(id).close();
  $('workspace').hidden = true; $('loginPanel').hidden = false;
  authBusy(false); renderAuth('login');
  renderAdminView('posts');
  notice('actionNotice'); notice('loginNotice', message, message ? kind : '');
}
function endedError() { return Object.assign(new Error('Session ended'), { name: 'SessionEnded' }); }
function failureMessage(status) {
  if (status === 409) return '항목이 변경되었거나 아직 삭제할 수 없어요. 목록을 새로고침하고 다시 확인해 주세요.';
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
    const message = response.status === 429 ? '요청이 많아요. 잠시 후 다시 시도해 주세요.'
      : login === 'register' ? '토큰 또는 인증 코드를 확인해 주세요.'
      : login === 'account' ? '등록 시간이 만료됐거나 등록 정보가 변경됐어요. 토큰부터 다시 확인해 주세요.'
      : login === 'login' ? '아이디, 비밀번호 또는 인증 코드를 확인해 주세요.' : '세션이 만료됐어요. 다시 로그인해 주세요.';
    sessionEnded(message);
    if (response.status === 401 && ['register', 'account'].includes(login)) renderAuth('register');
    throw endedError();
  }
  if (login && response.status === 409) throw new Error('이미 등록된 토큰이거나 사용할 수 없는 아이디예요. 입력 내용을 확인해 주세요.');
  if (login && response.status === 400) throw new Error('아이디와 비밀번호의 형식을 확인해 주세요.');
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
function setExpiry(value, adminId = 'admin') {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp) || timestamp <= Date.now() || timestamp > Date.now() + 15 * 60 * 1000 + 1000) {
    sessionEnded(); throw endedError();
  }
  state.expiresAt = timestamp;
  state.adminId = adminId; $('currentAdminId').textContent = adminId;
  registrationToken = ''; registrationExpiresAt = 0; clearAuthInputs();
  $('loginPanel').hidden = true; $('workspace').hidden = false;
  notice('loginNotice'); tick();
}
function tick() {
  if (registrationExpiresAt) {
    const remaining = Math.ceil((registrationExpiresAt - Date.now()) / 1000);
    if (remaining <= 0) {
      switchAuth('register'); notice('loginNotice', '등록 시간이 만료됐어요. 토큰과 새 인증 코드로 다시 확인해 주세요.', 'error');
    } else $('registrationTimer').textContent = `등록 확인은 ${Math.floor(remaining / 60)}분 ${remaining % 60}초 동안 유효해요.`;
  }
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
  $('logoutButton').disabled = busy || state.loggingOut;
  document.querySelectorAll('button[data-operation]').forEach(button => { button.disabled = busy || button.dataset.unavailable === 'true'; });
  for (const control of deletionControls) if (control.button.isConnected) updateDeletion(control);
}
function authorLine(target, prefix = '') {
  const line = element('div', 'meta author-line');
  line.append(element('span', '', `${prefix}${target.nickname || '정보 없음'}`));
  const block = operationButton('차단', 'danger', () => {
    if (block.disabled || state.mutation || !target.canBlock) return;
    openBlock(target);
  });
  block.dataset.unavailable = String(!target.canBlock);
  block.disabled = state.mutation || !target.canBlock;
  block.setAttribute('aria-label', `${target.nickname || '작성자'} 차단`);
  if (!target.canBlock) block.title = '이전 글에는 작성자 식별 정보가 없어 차단할 수 없어요.';
  line.append(block);
  if (!target.canBlock) line.append(element('span', '', '이전 글 · 식별 정보 없음'));
  else if (target.authorBlocked) line.append(element('span', 'badge hidden-badge',
    target.blockExpiresAt ? `${formatDate(target.blockExpiresAt)}까지 차단` : '영구 차단 중'));
  return line;
}
function openBlock(target) {
  if (state.mutation || !target.canBlock) return;
  state.blockTarget = target;
  $('blockDescription').textContent = `“${target.nickname || '작성자'}”의 사이트 접속을 차단해요.`;
  resetBlockForm();
  $('blockDialog').showModal(); $('blockDuration').focus();
}
function updateBlockDuration() {
  const days = $('blockDuration').value === 'days';
  $('blockDaysField').hidden = !days;
  $('blockDays').disabled = !days; $('blockDays').required = days;
}
function resetBlockForm() {
  $('blockDuration').value = 'days'; $('blockDays').value = '1'; $('blockReason').value = '';
  $('blockNotice').textContent = ''; updateBlockDuration();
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
    authorLine({ ...post, type: 'post' }, '작성자: '),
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
function renderAdminView(view) {
  state.view = view;
  $('postsPanel').hidden = view !== 'posts'; $('logsPanel').hidden = view !== 'logs';
  $('reportsPanel').hidden = view !== 'reports';
  $('blocksPanel').hidden = view !== 'blocks';
  for (const button of document.querySelectorAll('[data-admin-view]')) {
    button.setAttribute('aria-selected', String(button.dataset.adminView === view));
  }
}
function renderReport(report) {
  const card = element('article', 'report-card');
  const badges = element('div', 'badges');
  badges.append(element('span', 'badge', report.type === 'post' ? '게시물' : '댓글'), element('span', 'badge report-badge', `신고 ${Number(report.reportCount)}회`));
  if (report.hidden) badges.append(element('span', 'badge hidden-badge', report.reportHidden ? '신고로 자동 숨김' : '관리자 숨김'));
  else badges.append(element('span', 'badge', '공개 중'));
  card.append(badges, element('h3', '', report.title), authorLine(report), element('p', 'meta', formatDate(report.createdAt)),
    element('p', 'detail-text', report.content), element('p', 'detail-text', report.detailedDescription || ''));
  if (report.type === 'comment' && report.parentHidden) card.append(element('p', 'hint', '원 게시물도 숨겨져 있어요. 댓글 복구 후에도 원 게시물이 복구되어야 공개돼요.'));
  const actions = element('div', 'actions');
  const target = { ...report, label: report.type === 'comment' ? `${report.title}의 댓글 (${report.nickname})` : report.title };
  actions.append(operationButton('원 게시물 보기', '', () => openDetail(report.postId)),
    operationButton('신고 반려', '', () => {
      if (window.confirm(`“${target.label}”의 신고를 반려할까요? 신고 횟수를 초기화하고 자동 숨김을 해제해요.`)) void perform(target, 'dismiss-reports');
    }));
  if (report.hidden) actions.append(operationButton('숨김 복구', '', () => {
    if (window.confirm(`“${target.label}”을 복구할까요? 신고 횟수도 초기화돼요.`)) void perform(target, 'unhide');
  }));
  else actions.append(operationButton('숨기기', '', () => {
    if (window.confirm(`“${target.label}”을 숨길까요?`)) void perform(target, 'hide');
  }));
  actions.append(operationButton('영구 삭제', 'danger', () => openForce(target)));
  card.append(actions); $('reportList').append(card);
}
async function loadReports(append = false) {
  if (!storedSession() || (append && (state.reportsLoading || !state.reportCursor))) return;
  if (!append) {
    reportsController?.abort(); reportsController = new AbortController();
    $('reportList').replaceChildren(); state.reportCursor = null;
  }
  const revision = append ? state.reportRevision : ++state.reportRevision;
  state.reportsLoading = true; $('loadMoreReports').disabled = true;
  $('reportList').setAttribute('aria-busy', 'true'); $('reportStatus').textContent = '신고를 불러오고 있어요.';
  notice('reportNotice');
  const query = new URLSearchParams({ type: state.reportType, limit: '20' });
  if (append) query.set('cursor', state.reportCursor);
  try {
    const result = await apiJson(`/api/admin/reports?${query}`, { signal: reportsController.signal });
    if (revision !== state.reportRevision) return;
    if (!Array.isArray(result.reports)) throw new Error('신고 목록 응답을 확인할 수 없어요.');
    result.reports.forEach(renderReport); state.reportCursor = result.nextCursor || null;
    $('loadMoreReports').hidden = !state.reportCursor;
    const count = $('reportList').children.length;
    $('reportStatus').textContent = count ? `${count}개 표시 중` : '검토할 신고가 없어요.';
  } catch (error) { if (revision === state.reportRevision) showError(error, 'reportNotice'); }
  finally {
    if (revision === state.reportRevision) { state.reportsLoading = false; $('loadMoreReports').disabled = false; $('reportList').setAttribute('aria-busy', 'false'); }
  }
}
async function loadLogs(append = false) {
  if (!storedSession() || (append && (state.logsLoading || !state.logCursor))) return;
  if (!append) {
    logsController?.abort(); logsController = new AbortController();
    $('activityLog').replaceChildren(); state.logCursor = null;
  }
  const revision = append ? state.logRevision : ++state.logRevision;
  state.logsLoading = true; $('loadMoreLogs').disabled = true; $('activityLog').setAttribute('aria-busy', 'true');
  $('logStatus').textContent = '로그를 불러오고 있어요.';
  notice('logNotice');
  const query = new URLSearchParams({ category: state.logCategory, limit: '20' });
  if (append) query.set('cursor', state.logCursor);
  try {
    const result = await apiJson(`/api/admin/logs?${query}`, { signal: logsController.signal });
    if (revision !== state.logRevision) return;
    if (!Array.isArray(result.logs)) throw new Error('로그 응답을 확인할 수 없어요.');
    for (const log of result.logs) $('activityLog').append(element('li', '', formatAdminLog(log)));
    state.logCursor = result.nextCursor || null; $('loadMoreLogs').hidden = !state.logCursor;
    const count = $('activityLog').children.length;
    $('logStatus').textContent = count ? `${count}개 표시 중` : '아직 기록된 활동이 없어요.';
    if (result.unconfirmedCount > 0) notice('logNotice', `완료 여부를 확인해야 하는 작업이 ${Number(result.unconfirmedCount)}건 있어요. 운영자에게 확인해 주세요.`, 'error');
  } catch (error) {
    if (revision === state.logRevision && !['SessionEnded', 'AbortError'].includes(error.name)) {
      notice('logNotice', error.message, 'error'); $('logStatus').textContent = '로그를 불러오지 못했어요.';
    }
  } finally {
    if (revision === state.logRevision) {
      state.logsLoading = false; $('loadMoreLogs').disabled = false; $('activityLog').setAttribute('aria-busy', 'false');
    }
  }
}
function renderUserBlock(block) {
  const card = element('article', 'blocked-user-card');
  const duration = formatBlockDuration(block.duration);
  const badges = element('div', 'badges');
  badges.append(element('span', 'badge hidden-badge', `${duration} 차단 중`));
  card.append(badges, element('h3', '', block.nickname || '작성자 정보 없음'),
    element('p', 'meta', `차단 기준: ${block.targetType === 'comment' ? '댓글' : '게시물'} 작성자`),
    element('p', 'meta', `차단 관리자: ${block.adminId}`),
    element('p', 'meta', `차단 시각: ${formatDate(block.createdAt)}`),
    element('p', 'meta', block.expiresAt ? `차단 만료: ${formatDate(block.expiresAt)}` : '차단 만료: 없음 (영구)'),
    element('p', 'meta block-reason', `차단 사유: ${block.reason || '기록 없음'}`));
  const actions = element('div', 'actions');
  actions.append(operationButton('차단 해제', '', () => { void releaseBlock(block); }));
  card.append(actions); $('blocksList').append(card);
}
async function loadBlocks(append = false) {
  if (!storedSession() || (append && (state.blocksLoading || !state.blockCursor))) return;
  if (!append) {
    blocksController?.abort(); blocksController = new AbortController();
    $('blocksList').replaceChildren(); state.blockCursor = null;
    $('loadMoreBlocks').hidden = true; notice('blocksNotice');
  }
  const revision = append ? state.blockRevision : ++state.blockRevision;
  state.blocksLoading = true; $('loadMoreBlocks').disabled = true;
  $('blocksList').setAttribute('aria-busy', 'true'); $('blocksStatus').textContent = '차단 목록을 불러오고 있어요.';
  const query = new URLSearchParams({ limit: '20' });
  if (append) query.set('cursor', state.blockCursor);
  try {
    const result = await apiJson(`/api/admin/blocks?${query}`, { signal: blocksController.signal });
    if (revision !== state.blockRevision) return;
    if (!Array.isArray(result.blocks)) throw new Error('차단 목록 응답을 확인할 수 없어요.');
    result.blocks.forEach(renderUserBlock); state.blockCursor = result.nextCursor || null;
    $('loadMoreBlocks').hidden = !state.blockCursor;
    const count = $('blocksList').children.length;
    $('blocksStatus').textContent = count ? `${count}명 표시 중` : '현재 차단된 이용자가 없어요.';
    return true;
  } catch (error) {
    if (revision === state.blockRevision) { showError(error, 'blocksNotice'); $('blocksStatus').textContent = '차단 목록을 불러오지 못했어요.'; }
    return false;
  } finally {
    if (revision === state.blockRevision) {
      state.blocksLoading = false; $('loadMoreBlocks').disabled = false; $('blocksList').setAttribute('aria-busy', 'false');
    }
  }
}
async function releaseBlock(block) {
  if (state.mutation || state.loggingOut || !storedSession()) return;
  if (!window.confirm(`“${block.nickname || '작성자'}”의 차단을 해제할까요? 같은 익명 쿠키의 사이트 접근을 다시 허용해요.`)) return;
  mutationBusy(true); notice('blocksNotice');
  try {
    await apiJson(`/api/admin/blocks/${encodeURIComponent(block.id)}/unblock`, { method: 'POST' });
    const refreshed = await loadBlocks();
    if (refreshed && storedSession()) notice('blocksNotice', '차단을 해제했어요.', 'success');
  } catch (error) { showError(error, 'blocksNotice'); }
  finally { mutationBusy(false); }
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
    content.append(element('p', 'meta', `장소: ${post.location || '정보 없음'}`), authorLine({ ...post, type: 'post' }, '작성자: '), element('p', 'meta', formatDate(post.createdAt)));
    if (post.hidden) content.append(element('span', 'badge hidden-badge', '숨김'));
    const photo = element('div', 'photo-box detail-photo'); content.append(photo);
    content.append(element('p', 'detail-text', post.simpleDescription || ''), element('p', 'detail-text', post.detailedDescription || ''));
    content.append(controls({ ...post, type: 'post', label: post.item }));
    const comments = Array.isArray(post.comments) ? post.comments : [];
    content.append(element('h3', 'comment-heading', `댓글 ${comments.length}개`));
    if (!comments.length) content.append(element('p', 'hint', '등록된 댓글이 없어요.'));
    for (const comment of comments) {
      const article = element('article', 'comment');
      article.append(authorLine({ ...comment, type: 'comment' }), element('p', 'meta', formatDate(comment.createdAt)));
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
async function perform(target, action, duration, reason) {
  if (state.mutation) return;
  mutationBusy(true); notice('actionNotice');
  const path = `/api/admin/${target.type === 'post' ? 'posts' : 'comments'}/${encodeURIComponent(target.id)}`;
  const detailId = state.detailId;
  try {
    const result = await apiJson(action === 'delete' ? path : action === 'force' ? `${path}?force=1` : `${path}/${action}`, {
      method: ['delete', 'force'].includes(action) ? 'DELETE' : 'POST',
      ...(action === 'block' ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ duration, reason }) } : {})
    });
    if (action === 'block' && result.blocksCurrentBrowser) { window.location.reload(); return; }
    if (target.type === 'post' && ['delete', 'force'].includes(action) && detailId === target.id) $('detailDialog').close();
    await loadList();
    if (storedSession() && state.view === 'logs') await loadLogs();
    if (storedSession() && state.view === 'reports') await loadReports();
    if (storedSession() && state.view === 'blocks') await loadBlocks();
    if (storedSession() && $('detailDialog').open && detailId) await openDetail(detailId);
    if (storedSession()) notice('actionNotice', action === 'block' ? '선택한 기간으로 이용자를 차단했어요.' : ['delete', 'force'].includes(action) ? '삭제했어요.' : action === 'hide' ? '숨겼어요.' : action === 'dismiss-reports' ? '신고를 반려했어요.' : '복구했어요.', 'success');
  } catch (error) { showError(error); }
  finally { mutationBusy(false); }
}
async function acceptSession(result) {
  if (typeof result.token !== 'string' || result.token.length > 1024
    || typeof result.adminId !== 'string' || !/^[a-z][a-z0-9]{2,31}$/.test(result.adminId)) {
    throw new Error('로그인 응답을 확인할 수 없어요.');
  }
  try { sessionStorage.setItem(SESSION_KEY, result.token); }
  catch { throw new Error('이 브라우저에서는 세션을 저장할 수 없어요. 저장소 설정을 확인해 주세요.'); }
  result.token = '';
  setExpiry(result.expiresAt, result.adminId); await loadList();
}
$('loginForm').addEventListener('submit', async event => {
  event.preventDefault();
  if ($('loginButton').disabled) return;
  let id = $('adminId').value, password = $('adminPassword').value, otp = $('adminOtp').value;
  const valid = /^[a-z][a-z0-9]{2,31}$/.test(id) && Boolean(password) && /^[0-9]{6}$/.test(otp);
  clearAuthInputs();
  if (!valid) { id = ''; password = ''; otp = ''; notice('loginNotice', '아이디, 비밀번호 또는 인증 코드를 확인해 주세요.', 'error'); return; }
  let payload = JSON.stringify({ id, password });
  const headers = new Headers({ 'Content-Type': 'application/json', 'X-Admin-OTP': otp });
  id = ''; password = ''; otp = '';
  const controller = authController = new AbortController(); authBusy(true); notice('loginNotice', '확인하고 있어요.');
  try {
    const result = await apiJson('/api/admin/login', { method: 'POST', headers, body: payload, signal: authController.signal }, 'login');
    payload = ''; await acceptSession(result);
  } catch (error) {
    showError(error, 'loginNotice');
  } finally { payload = ''; if (authController === controller) authBusy(false); }
});
$('registrationTokenForm').addEventListener('submit', async event => {
  event.preventDefault();
  if ($('verifyRegistrationButton').disabled) return;
  let token = $('adminToken').value, otp = $('registerOtp').value;
  const valid = Boolean(token) && /^[0-9]{6}$/.test(otp);
  clearAuthInputs();
  if (!valid) { token = ''; otp = ''; notice('loginNotice', '토큰 또는 인증 코드를 확인해 주세요.', 'error'); return; }
  const headers = new Headers();
  try { headers.set('Authorization', `Bearer ${token}`); headers.set('X-Admin-OTP', otp); }
  catch { notice('loginNotice', '토큰 또는 인증 코드를 확인해 주세요.', 'error'); return; }
  finally { token = ''; otp = ''; }
  const controller = authController = new AbortController(); authBusy(true); notice('loginNotice', '토큰을 확인하고 있어요.');
  try {
    const result = await apiJson('/api/admin/register/start', { method: 'POST', headers, signal: authController.signal }, 'register');
    const expiresAt = Date.parse(result.expiresAt);
    if (typeof result.registrationToken !== 'string' || result.registrationToken.length > 1024
      || !Number.isFinite(expiresAt) || expiresAt <= Date.now() || expiresAt > Date.now() + 5 * 60 * 1000 + 1000) {
      throw new Error('등록 응답을 확인할 수 없어요.');
    }
    registrationToken = result.registrationToken; result.registrationToken = '';
    registrationExpiresAt = expiresAt; renderAuth('account'); notice('loginNotice'); tick();
  } catch (error) { showError(error, 'loginNotice'); }
  finally { if (authController === controller) authBusy(false); }
});
$('registrationAccountForm').addEventListener('submit', async event => {
  event.preventDefault();
  if ($('saveAccountButton').disabled) return;
  let id = $('newAdminId').value, password = $('newAdminPassword').value, confirmation = $('newAdminPasswordConfirm').value;
  const valid = /^[a-z][a-z0-9]{2,31}$/.test(id) && [...password].length >= 12 && password.length <= 128 && password === confirmation;
  clearAuthInputs();
  if (!valid) { id = ''; password = ''; confirmation = ''; notice('loginNotice', '아이디 형식과 12~128자 비밀번호, 비밀번호 확인을 살펴봐 주세요.', 'error'); return; }
  if (!registrationToken || Date.now() >= registrationExpiresAt) { switchAuth('register'); notice('loginNotice', '토큰과 인증 코드부터 다시 확인해 주세요.', 'error'); return; }
  let payload = JSON.stringify({ id, password }); id = ''; password = ''; confirmation = '';
  const headers = new Headers({ 'Content-Type': 'application/json', Authorization: `Bearer ${registrationToken}` });
  const controller = authController = new AbortController(); authBusy(true); notice('loginNotice', '계정을 등록하고 있어요.');
  try {
    const result = await apiJson('/api/admin/register/complete', { method: 'POST', headers, body: payload, signal: authController.signal }, 'account');
    payload = ''; await acceptSession(result);
  } catch (error) { showError(error, 'loginNotice'); }
  finally { payload = ''; if (authController === controller) authBusy(false); }
});
document.querySelectorAll('[data-auth-view]').forEach(button => button.addEventListener('click', () => {
  if (['login', 'register'].includes(button.dataset.authView)) switchAuth(button.dataset.authView);
}));
$('logoutButton').addEventListener('click', async () => {
  if (state.loggingOut || state.mutation) return;
  state.loggingOut = true; $('logoutButton').disabled = true;
  try {
    await apiJson('/api/admin/logout', { method: 'POST' });
    sessionEnded('로그아웃했어요.', 'success');
  } catch (error) {
    if (error.name !== 'SessionEnded') sessionEnded('이 브라우저에서는 로그아웃했어요. 서버의 로그아웃 기록을 확인하지 못했어요.');
  } finally { state.loggingOut = false; $('logoutButton').disabled = false; }
});
document.querySelectorAll('[data-admin-view]').forEach(button => button.addEventListener('click', () => {
  if (state.loggingOut) return;
  const view = button.dataset.adminView;
  renderAdminView(view);
  if ($('detailDialog').open) $('detailDialog').close();
  if (view === 'logs') void loadLogs(); else if (view === 'reports') void loadReports(); else if (view === 'blocks') void loadBlocks(); else void loadList();
}));
$('refreshBlocks').addEventListener('click', () => { notice('blocksNotice'); void loadBlocks(); });
$('loadMoreBlocks').addEventListener('click', () => { void loadBlocks(true); });
$('refreshReports').addEventListener('click', () => { void loadReports(); });
$('loadMoreReports').addEventListener('click', () => { void loadReports(true); });
$('reportType').addEventListener('change', () => { state.reportType = $('reportType').value; void loadReports(); });
$('refreshLogs').addEventListener('click', () => { void loadLogs(); });
$('loadMoreLogs').addEventListener('click', () => { void loadLogs(true); });
$('logCategory').addEventListener('change', () => { state.logCategory = $('logCategory').value; void loadLogs(); });
$('searchForm').addEventListener('submit', event => { event.preventDefault(); state.query = $('searchQuery').value.trim(); void loadList(); });
document.querySelectorAll('[data-status]').forEach(button => button.addEventListener('click', () => {
  state.status = button.dataset.status;
  document.querySelectorAll('[data-status]').forEach(tab => tab.setAttribute('aria-selected', String(tab === button)));
  $('postList').setAttribute('aria-labelledby', button.id); void loadList();
}));
$('loadMore').addEventListener('click', () => { void loadList(true); });
$('closeDetail').addEventListener('click', () => $('detailDialog').close());
$('detailDialog').addEventListener('close', () => { state.detailId = null; detailController?.abort(); revoke(detailUrls); $('detailContent').replaceChildren(); });
$('cancelBlock').addEventListener('click', () => $('blockDialog').close());
$('blockDialog').addEventListener('close', () => { state.blockTarget = null; resetBlockForm(); });
$('blockDuration').addEventListener('change', updateBlockDuration);
$('confirmBlock').addEventListener('click', () => {
  if (state.mutation || !state.blockTarget) return;
  const mode = $('blockDuration').value, days = $('blockDays').value;
  if (!['days', 'permanent'].includes(mode) || (mode === 'days' && (!/^[1-9]\d{0,4}$/.test(days) || Number(days) > 36500))) {
    $('blockNotice').textContent = '차단 일수는 1~36,500일의 정수로 입력해 주세요.'; $('blockDays').focus(); return;
  }
  const reason = $('blockReason').value.replace(/\r\n?/g, '\n').trim();
  if (!reason || reason.length > 500 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(reason)) {
    $('blockNotice').textContent = '차단 사유는 1~500자로 입력해 주세요.'; $('blockReason').focus(); return;
  }
  const target = state.blockTarget, duration = mode === 'permanent' ? 'permanent' : `${days}d`;
  state.blockTarget = null; $('blockDialog').close(); void perform(target, 'block', duration, reason);
});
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
window.addEventListener('pagehide', () => { clearAuthInputs(); registrationToken = ''; registrationExpiresAt = 0; authController?.abort(); revoke(listUrls); revoke(detailUrls); });
setInterval(tick, 1000);
async function bootstrap() {
  authBusy(false);
  if (!storedSession()) return;
  try { const session = await apiJson('/api/admin/session'); setExpiry(session.expiresAt, session.adminId || 'admin'); await loadList(); }
  catch (error) { if (error.name !== 'SessionEnded') sessionEnded(error.message); }
}
void bootstrap();
