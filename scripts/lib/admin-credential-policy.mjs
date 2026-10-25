// Pure naming policy: importing this module never creates or reads credentials.
export function additionalAdminNames(adminId) {
  if (typeof adminId !== 'string' || !/^[a-z][a-z0-9]{2,31}$/.test(adminId)) {
    throw new Error('관리자 ID는 소문자 영문으로 시작하는 영문·숫자 3~32자로 정해 주세요.');
  }
  if (adminId === 'admin') {
    throw new Error('admin은 기존 관리자에게 예약돼 있어요. 새 ID를 사용해 주세요.');
  }
  const suffix = adminId.toUpperCase();
  return Object.freeze({
    adminId,
    tokenName: `ADMIN_TOKEN_${suffix}`,
    totpName: `ADMIN_TOTP_SECRET_${suffix}`
  });
}
