const clock = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit',
  day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });

export function formatLogTime(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '시간 기록 없음';
  const parts = Object.fromEntries(clock.formatToParts(date).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
}

export function formatBlockDuration(duration) {
  if (duration === 'permanent') return '영구';
  return typeof duration === 'string' && /^[1-9]\d*d$/.test(duration) ? `${duration.slice(0, -1)}일` : duration;
}

export function formatAdminLog(log) {
  const prefix = `${formatLogTime(log.createdAt)} 관리자 ${log.adminId}가 `;
  if (log.eventType === 'login') return prefix + '로그인했습니다.';
  if (log.eventType === 'logout') return prefix + '로그아웃했습니다.' + (log.reason === 'session_expired' ? ' (세션 만료)' : '');
  const target = log.targetType === 'comment' ? '댓글' : '게시물';
  const text = log.targetText ?? (log.targetType === 'comment' ? '내용 기록 없음' : '제목 기록 없음');
  if (log.eventType === 'unblock') return prefix + `${target} 작성자 ${text} (${log.targetId})의 차단을 해제했습니다.`;
  if (log.eventType === 'block') {
    const duration = formatBlockDuration(log.duration);
    return prefix + `${target} 작성자 ${text} (${log.targetId})를 ${duration} 차단했습니다.`
      + (log.expiresAt ? ` 만료: ${formatLogTime(log.expiresAt)} (KST)` : '')
      + ` 사유: ${log.reason || '기록 없음'}`;
  }
  if (log.eventType === 'report_dismiss') return prefix + `${target} ${text} (${log.targetId})의 신고를 반려했습니다.`;
  const verb = { hide: '숨겼습니다.', unhide: '복구했습니다.', delete: '삭제했습니다.', force_delete: '삭제했습니다. (긴급 삭제)' }[log.eventType];
  return prefix + `${target} ${text} (${log.targetId})를 ${verb || '처리했습니다.'}`;
}
