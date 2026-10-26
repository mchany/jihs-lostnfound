import { commentTurnstile } from './comment-turnstile.js';

let pending = false;
let widget;
// Each retry receives its own single-use token. Concurrent requests never share one.
export function requestPasswordChallenge() {
  if (pending) return Promise.reject(new Error('진행 중인 추가 인증을 먼저 완료해 주세요.'));
  const dialog = document.getElementById('passwordChallengeDialog');
  const form = document.getElementById('passwordChallengeForm');
  const submit = document.getElementById('passwordChallengeSubmit');
  const cancel = document.getElementById('passwordChallengeCancel');
  if (!dialog || !form || !submit || !cancel) return Promise.reject(new Error('페이지를 새로고침한 뒤 다시 시도해 주세요.'));
  pending = true;
  return new Promise((resolve, reject) => {
    let settled = false;
    widget ??= commentTurnstile('passwordChallenge', 'password_check', submit,
      '비밀번호를 확인하려면 추가 인증을 완료해 주세요.');
    function finish(token) {
      if (settled) return;
      settled = true;
      widget.destroy();
      form.removeEventListener('submit', send);
      cancel.removeEventListener('click', cancelClick);
      dialog.removeEventListener('close', cancelled);
      window.removeEventListener('pagehide', cancelled);
      dialog.close();
      pending = false;
      if (token) resolve(token);
      else reject(new Error('추가 인증을 취소했어요.'));
    }
    function send(event) {
      event.preventDefault();
      try { finish(widget.getToken()); } catch { /* The widget explains how to retry. */ }
    }
    function cancelled() { finish(); }
    function cancelClick() { dialog.close(); }
    form.addEventListener('submit', send);
    cancel.addEventListener('click', cancelClick);
    dialog.addEventListener('close', cancelled);
    window.addEventListener('pagehide', cancelled, { once: true });
    try { dialog.showModal(); void widget.initialize(); }
    catch { finish(); }
  });
}
