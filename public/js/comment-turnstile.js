import { getPublicConfig } from './api.js';

let apiPromise;
let configPromise;

function loadAPI() {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (apiPromise) return apiPromise;
  const script = document.createElement('script');
  script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
  script.async = true;
  script.defer = true;
  apiPromise = new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      script.remove();
      reject(new Error('Turnstile loading timed out'));
    }, 12000);
    script.addEventListener('load', () => {
      window.clearTimeout(timeout);
      if (window.turnstile) resolve(window.turnstile);
      else reject(new Error('Turnstile API unavailable'));
    }, { once: true });
    script.addEventListener('error', () => {
      window.clearTimeout(timeout);
      script.remove();
      reject(new Error('Turnstile loading failed'));
    }, { once: true });
    document.head.append(script);
  }).catch(error => { apiPromise = null; throw error; });
  return apiPromise;
}

export function commentTurnstile(prefix, action, submit) {
  const field = document.getElementById(prefix + 'Field');
  const container = document.getElementById(prefix + 'Widget');
  const status = document.getElementById(prefix + 'Status');
  const retry = document.getElementById(prefix + 'Retry');
  let widgetId = null;
  let token = '';
  let generation = 0;
  let active = false;
  let submitting = false;

  function updateSubmit() { submit.disabled = submitting || (active && !token); }
  function fail(message) {
    token = '';
    status.textContent = message;
    retry.hidden = false;
    updateSubmit();
  }
  function removeWidget() {
    if (widgetId !== null && window.turnstile) {
      try { window.turnstile.remove(widgetId); } catch {}
    }
    widgetId = null;
    token = '';
    container.replaceChildren();
  }
  async function initialize(force = false) {
    const current = ++generation;
    active = true;
    field.hidden = false;
    removeWidget();
    retry.hidden = true;
    status.textContent = '인증을 불러오고 있어요.';
    updateSubmit();
    try {
      if (force || !configPromise) {
        configPromise = getPublicConfig().catch(error => { configPromise = null; throw error; });
      }
      const config = await configPromise;
      if (!config.turnstileEnabled || !config.turnstileSiteKey) throw new Error('Turnstile is not configured');
      const api = await loadAPI();
      if (current !== generation) return;
      status.textContent = '댓글을 저장하기 전에 인증을 완료해 주세요.';
      widgetId = api.render(container, {
        sitekey: config.turnstileSiteKey,
        action,
        size: 'compact',
        theme: 'auto',
        retry: 'auto',
        'refresh-expired': 'manual',
        'refresh-timeout': 'manual',
        callback(value) {
          if (current !== generation) return;
          token = value;
          status.textContent = '인증이 완료됐어요.';
          retry.hidden = true;
          updateSubmit();
        },
        'error-callback'() { if (current === generation) fail('인증 중 문제가 생겼어요. 다시 시도해 주세요.'); },
        'expired-callback'() { if (current === generation) fail('인증이 만료됐어요. 다시 인증해 주세요.'); },
        'timeout-callback'() { if (current === generation) fail('인증 시간이 초과됐어요. 다시 인증해 주세요.'); }
      });
    } catch {
      if (current !== generation) return;
      removeWidget();
      fail('인증을 불러오지 못했어요. 다시 시도해 주세요.');
    }
  }
  retry.addEventListener('click', () => void initialize(true));
  return {
    initialize,
    getToken() {
      let response = '';
      try { if (widgetId !== null && active && token) response = window.turnstile.getResponse(widgetId); } catch {}
      if (!response) {
        fail('댓글을 저장하기 전에 인증을 완료해 주세요.');
        throw new Error('댓글을 저장하기 전에 인증을 완료해 주세요.');
      }
      return response;
    },
    reset() {
      token = '';
      status.textContent = '다시 저장하려면 새 인증을 완료해 주세요.';
      updateSubmit();
      if (widgetId !== null && window.turnstile) {
        try { window.turnstile.reset(widgetId); }
        catch { fail('인증을 다시 시도해 주세요.'); }
      }
    },
    setSubmitting(value) { submitting = value; updateSubmit(); },
    destroy() {
      generation++;
      active = false;
      removeWidget();
      field.hidden = true;
      updateSubmit();
    }
  };
}
