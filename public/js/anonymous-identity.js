let pending;

async function establishIdentity() {
  // The second request proves that the browser actually stored the HttpOnly cookie.
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    let response, body;
    try {
      response = await fetch('/api/identity', { method: 'POST', credentials: 'same-origin',
        cache: 'no-store', redirect: 'error', signal: controller.signal });
      body = await response.json();
    } finally { clearTimeout(timeout); }
    if (!response.ok) throw new Error(body.error || '익명 식별 쿠키를 준비할 수 없어요.');
    if (body.ok !== true || typeof body.confirmed !== 'boolean' || typeof body.expiresAt !== 'string'
      || !Number.isFinite(Date.parse(body.expiresAt)) || Date.parse(body.expiresAt) <= Date.now()) {
      throw new Error('익명 식별 쿠키 응답을 확인할 수 없어요.');
    }
    if (body.confirmed) return { confirmed: true, expiresAt: body.expiresAt };
  }
  throw new Error('익명 식별 쿠키를 저장하려면 쿠키를 허용해 주세요.');
}

export function ensureAnonymousIdentity() {
  if (!pending) {
    const locks = typeof navigator === 'undefined' ? null : navigator.locks;
    // Same-origin Web Locks serialize first issuance across tabs when supported.
    pending = Promise.resolve().then(() => locks?.request
      ? locks.request('jihs-anonymous-identity', establishIdentity) : establishIdentity())
      .finally(() => { pending = undefined; });
  }
  return pending;
}

// Public reading stays available; password-protected writes and reports await this helper.
if (typeof document !== 'undefined') void ensureAnonymousIdentity().catch(() => {});
