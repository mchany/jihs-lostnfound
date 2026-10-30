const timeFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit',
  day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });

function koreanTime(value) {
  const parts = Object.fromEntries(timeFormat.formatToParts(new Date(value)).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second} (한국 시간)`;
}
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}
function isPageRequest(request, pathname) {
  if (!['GET', 'HEAD'].includes(request.method)) return false;
  const destination = request.headers.get('Sec-Fetch-Dest');
  if (destination && !['document', 'iframe', 'frame'].includes(destination)) return false;
  if (request.headers.get('Sec-Fetch-Mode') === 'navigate' || destination) return true;
  const accept = request.headers.get('Accept') || '';
  if (accept.includes('text/html')) return true;
  // Older clients without fetch metadata still receive a useful page at site URLs.
  return !accept && (!/\.[^/]+$/.test(pathname) || /\.html$/i.test(pathname));
}

export function blockedResponse(request, blocked) {
  const duration = blocked.expires_at === null ? '영구' : /^[1-9]\d*d$/.test(blocked.duration)
    ? `${blocked.duration.slice(0, -1)}일` : '기간 지정';
  const expiresAt = blocked.expires_at === null ? null : new Date(blocked.expires_at).toISOString();
  const expiry = expiresAt === null ? '영구 차단 (해제 예정 없음)' : koreanTime(blocked.expires_at);
  const reason = blocked.reason || '차단 사유가 기록되지 않았습니다.';
  const message = `사이트 이용이 제한되었어요. 차단 기간: ${duration}. 해제 예정: ${expiry}. 사유: ${reason}`;
  const headers = { 'Content-Security-Policy': "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, noarchive',
    Vary: 'Cookie, Accept, Sec-Fetch-Dest, Sec-Fetch-Mode' };
  const pathname = new URL(request.url).pathname;
  if (/^\/api(?:\/|$)/i.test(pathname)) {
    return Response.json({ error: message, code: 'USER_BLOCKED', block: { duration: blocked.duration, expiresAt, reason } },
      { status: 403, headers });
  }
  if (!isPageRequest(request, pathname)) {
    return new Response('403 Forbidden', { status: 403, headers: { ...headers, 'Content-Type': 'text/plain; charset=utf-8' } });
  }
  const nonce = [...crypto.getRandomValues(new Uint8Array(16))].map(byte => byte.toString(16).padStart(2, '0')).join('');
  headers['Content-Security-Policy'] += `; style-src 'nonce-${nonce}'`;
  headers['Content-Type'] = 'text/html; charset=utf-8';
  return new Response(`<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark"><title>이용 제한 안내 · 중일분실물찾기</title>
<style nonce="${nonce}">
*{box-sizing:border-box}body{margin:0;background:#f3f5fa;color:#1d263b;font:16px/1.65 system-ui,-apple-system,"Segoe UI",sans-serif}
.shell{max-width:680px;margin:auto;padding:40px 20px 56px}.brand{margin:0 0 36px;font-size:18px;font-weight:750;color:#154a9e}
main{background:#fff;border:1px solid #dbe1ec;border-radius:18px;padding:36px}.label{margin:0 0 12px;color:#52617a;font-size:14px}
h1{font-size:clamp(26px,5vw,34px);line-height:1.35;letter-spacing:-.04em;margin:0 0 16px}h2{font-size:16px;margin:0 0 10px}
.intro,.hint{color:#52617a}.intro{margin:0 0 26px}dl{margin:0 0 28px;padding:20px 0;border-block:1px solid #dbe1ec;display:grid;grid-template-columns:104px minmax(0,1fr);gap:12px}
dt{color:#52617a}dd{margin:0;font-weight:650;overflow-wrap:anywhere}.reason{margin:0;padding:16px;background:#f3f5fa;border-radius:10px;white-space:pre-wrap;overflow-wrap:anywhere}
.hint{font-size:14px;margin:24px 0 20px}.button{display:inline-block;background:#154a9e;color:#fff;text-decoration:none;padding:10px 20px;border-radius:9px;font-weight:650;min-height:44px}
.button:focus-visible{outline:3px solid #538deb;outline-offset:3px}@media(max-width:480px){.shell{padding:24px 16px}main{padding:26px 22px}.brand{margin-bottom:24px}dl{grid-template-columns:1fr;gap:4px}dd+dt{margin-top:12px}}
@media(prefers-color-scheme:dark){body{background:#141b29;color:#eef2f9}main{background:#1c2535;border-color:#40506a}.brand{color:#95c0ff}.intro,.hint,.label,dt{color:#b5c2d9}dl{border-color:#40506a}.reason{background:#141b29}.button{background:#95c0ff;color:#142b4e}}
</style></head><body><div class="shell"><header><p class="brand">중일분실물찾기</p></header>
<main><p class="label">이용 제한 안내</p><h1>사이트 이용이 제한되었어요</h1>
<p class="intro">관리자에 의해 사이트 이용이 제한된 상태예요.<br>아래에서 차단 기간과 사유를 확인해 주세요.</p>
<dl><dt>차단 기간</dt><dd>${escapeHtml(duration)}</dd><dt>해제 예정</dt><dd>${escapeHtml(expiry)}</dd></dl>
<section aria-labelledby="reason-title"><h2 id="reason-title">차단 사유</h2><p class="reason">${escapeHtml(reason)}</p></section>
<p class="hint">${expiresAt === null ? '관리자가 차단을 해제하면 다시 이용할 수 있어요.' : '차단 기간이 지나거나 관리자가 해제하면 다시 이용할 수 있어요.'}</p>
<a class="button" href="/">다시 확인</a></main></div></body></html>`, { status: 403, headers });
}
