# 관리자 도구 1단계 운영 안내

이 단계는 DB 스키마 파일과 인증·보안 뼈대만 추가한다. 공개 API, UI, 업로드 API, 정리 Worker와 공유 정리 코드는 변경하지 않는다. 관리자 게시물·댓글 조작과 관리자 화면은 아직 없다.

## 파일과 역할

| 파일 | 역할 |
| --- | --- |
| `cloudflare/migrations/0001_admin_security.sql` | 숨김 컬럼, 관리자 감사·TOTP 상태·제한 테이블, 조회 인덱스. 한 번만 적용하는 정방향 SQL |
| `cloudflare/rollbacks/0001_admin_security.sql` | 이번 단계가 추가한 스키마만 제거하는 승인용 롤백 |
| `cloudflare/schema.sql` | 신규 설치용 스키마. 운영에 이미 있는 날짜·해결 시각·사진 정리 큐도 반영 |
| `functions/_shared/admin.js` | 설정 검사, TOTP, 세션, Access JWT, 출처 검사, HMAC IP 해시, D1 잠금·감사 헬퍼 |
| `functions/api/admin/[[path]].js`, `index.js` | 관리자 경로 진입점. 로그인 이외에는 모두 `requireAdmin`을 거친다 |
| `scripts/admin-totp-setup.mjs` | 사용자가 개인 터미널에서 직접 실행하는 TOTP 등록 도구. 자동 실행 금지 |
| `package.json`, `package-lock.json` | 허용된 두 직접 의존성의 버전 고정, 테스트 명령, 의존성이 요구하는 Node 최소 버전 |
| `tests/admin.test.mjs`, `tests/d1.mjs`, `tests/public-api.test.mjs` | node:test, 메모리 SQLite D1 어댑터, 공개 API 회귀 검증 |
| `docs/admin-stage1.md` | 운영 준비·실행 순서·보안 한계·검증 안내 |

## 적용 전 순서

1. 운영의 컬럼·테이블·인덱스와 행 수를 다시 읽고, 정방향 SQL의 대상이 아직 없는지 확인한다. 기존 마이그레이션 추적 테이블은 초기 점검 시 없었다.
2. 새 Time Travel bookmark를 읽어 기록한다. 보관 기간이 유한하므로 오래된 보고서의 bookmark만 믿고 적용하지 않는다.
3. 정방향 SQL 전문과 롤백 전문을 검토하고 원격 적용 승인을 별도로 받는다. 이 커밋은 마이그레이션을 자동 실행하지 않는다.
4. 승인 후에만 정방향 SQL 파일을 원격 실행한다. 기존 DB에 신규 설치용 `schema.sql`을 실행하지 않는다.
5. 숨김 기본값 0, 숨김 시각 NULL, 두 기존 테이블의 행 수 보존, 새 상태 행을 읽기 전용으로 확인한다. 사용자 활동으로 행 수가 변했으면 원인을 확인하며 기존 사용자 행은 수정·삭제하지 않는다.
6. 사용자가 세 관리자 시크릿을 등록했다고 알린 뒤 Production에서 이름만 확인한다. 시크릿 값을 조회하지 않는다.
7. 코드 푸시와 Production 배포는 별도 승인 후 진행한다. Git 연동 푸시는 배포를 유발할 수 있으므로 승인 전에는 원격 브랜치에도 푸시하지 않는다.
8. 새 Pages 빌드 로그에서 의존성 설치와 Functions 번들 성공을 모두 확인한다. 설치가 없거나 실패하면 대시보드를 변경하지 않고 사용자에게 보고한다.

승인 이후에 사용할 정방향 실행 명령:

```sh
npx wrangler d1 execute jungil-lost-and-found --remote --file cloudflare/migrations/0001_admin_security.sql
```

이 명령은 아직 실행하지 않았다. `wrangler.toml`과 대시보드 설정은 변경하지 않았다. 롤백은 관리자 코드 배포를 먼저 해제하고, 제거할 테이블·인덱스가 이번 마이그레이션 소유인지 다시 확인한 뒤 SQL 전문에 대해 별도 승인을 받아야 한다. `rate_limits`가 사전에 있었거나 다른 코드가 사용한다면 해당 DROP은 제외한다. 부분 적용 상태에서는 일괄 롤백 파일을 그대로 실행하지 말고 실제 생성된 항목만 검토한다. 롤백은 관리자 감사 기록·재사용 방지 상태·제한 상태를 없애므로 관리자가 활성화된 상태에서 실행하지 않는다.

## 사용자 수동 설정

- `ADMIN_TOKEN`, `ADMIN_SESSION_SECRET`은 사용자가 직접 만들고 Production 시크릿으로 등록한다. 각각 최소 32자이며 서로와 TOTP 키가 달라야 한다. 값은 이 문서·명령 인자·코드·보고에 넣지 않는다.
- 개인용 대화형 터미널에서 `node scripts/admin-totp-setup.mjs`를 사용자가 직접 실행한다. 이 작업을 수행한 에이전트는 스크립트를 실행하지 않았다. 키·URI는 터미널에만 출력하며 6자리 확인 입력은 화면에 표시하지 않는다. 파일·로그를 저장하지 않고 리다이렉션도 거절한다. 인증 앱 두 기기 등록과 안전한 비밀번호 관리자 백업을 권장한다. 터미널 기록·녹화·스크린샷·클립보드 기록은 사용자 책임으로 관리한다.
- `ADMIN_TOTP_SECRET`은 해당 스크립트로 만든 키를 사용자가 Production 시크릿으로 등록한다. 명령은 스크립트가 안내하며 대화형으로 입력한다.
- Access를 사용할 때만 `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`를 대시보드 변수로 모두 등록한다. 실제 값은 코드·문서에 넣지 않는다. 도메인은 스킴·경로 없이 Cloudflare Access 팀 호스트 이름으로 입력한다. 하나만 있거나 형식이 틀리면 관리자 기능이 503으로 닫힌다.
- 기존 비밀번호·Turnstile 시크릿은 조회하거나 변경하지 않는다.

## 인증과 제한 동작

로그인은 POST `/api/admin/login`의 Authorization Bearer 헤더와 `X-Admin-OTP` 헤더만 사용한다. 본문·쿼리·쿠키는 인증에 쓰지 않는다. 토큰은 SHA-256 후 Workers의 native timingSafeEqual로 비교한다. TOTP는 Web Crypto 플러그인의 비동기 API와 scure Base32만 사용하며 SHA-1, 6자리, 30초이다. 두 요인의 검사를 항상 함께 수행하고 TOTP 현재·직전·직후 step을 모두 검증한다. 형식이 틀린 코드도 동일한 수의 암호 연산을 거친다. 실패 응답은 동일한 401 구조·문구다. Node 테스트에서는 native `crypto.timingSafeEqual` 어댑터를 사용하고, Functions 번들에는 Node crypto를 넣지 않는다.

성공한 step은 D1의 조건부 UPDATE로 한 번만 소비한다. 성공 감사 INSERT를 같은 batch에 두어 감사 저장 실패 시 소비도 롤백한다. 토큰이 틀린 요청은 소비하지 않는다. 미래 step을 허용해 소비하면 그보다 이전 step도 사용할 수 없다. 허용 범위 내 미래 step을 쓴 뒤에는 더 큰 step을 기다려야 한다.

IP 실패 제한은 첫 실패부터 10분 동안 5회이며, 5번째 실패부터 429다. 전역 실패는 첫 실패부터 1시간 동안 집계하며 31번째 실패부터 모든 IP를 15분 잠근다. 성공은 실패 횟수에 포함하지 않는다. IP·전역 실패 횟수는 성공 시 초기화하지 않는다. 전역 1시간 창에 30회 초과 기록이 남아 있으면 15분 잠금 해제 뒤 다음 실패가 다시 잠금을 시작할 수 있다. 활성 잠금은 요청으로 연장하지 않으며 잠금 뒤 실패 감사 로그를 더 기록하지 않는다. 해제까지 초 단위 시간은 `Retry-After`에 전달한다.

일반 관리자 제한은 별도로 IP 해시당 첫 요청부터 10분 300회이며 301번째부터 429다. Access 거절 요청도 이 제한에 포함된다. 원문 IP가 없는 요청은 하나의 익명 제한 버킷을 공유한다. IP는 세션 시크릿을 키로 한 HMAC만 제한 테이블에 남는다. 감사에는 고정 관리자 대상, 허용 작업 이름, UUID, 시각만 남으며 IP 해시도 감사에 남기지 않는다. 만료된 관리자 제한 키는 간헐적으로 최대 100개씩 정리한다.

GET `/api/admin/session`은 유효한 서명 세션만 받는다. 원본 관리자 토큰은 이 경로에서 사용할 수 없다. 세션 payload에는 exp와 랜덤 jti만 담고 길이·서명·만료·15분 상한을 검증한다. expiresAt은 UTC ISO 문자열이다. 모든 관리자 응답은 no-store/nosniff이며 CORS 허용 헤더를 넣지 않는다. POST/PUT/DELETE는 Origin과 Sec-Fetch-Site가 있으면 각각 동일 origin과 same-origin이어야 한다.

Access 활성 시 JWT의 RS256 서명과 kid, iss, aud, exp, 선택적 nbf를 검증한다. JWT가 지정하는 외부 URL은 사용하지 않고 설정한 팀 도메인의 certs만 가져온다. 공용 JWKS만 60초 메모리 캐시하며 검증 실패 시 키 교체를 위해 갱신한다. 잘못된 JWT로 반복 fetch를 유발하지 않도록 갱신 사이에 5초 간격을 둔다. 키 교체 직후 이 간격 안에서는 일시적으로 401이 발생할 수 있다. JWKS 조회 실패는 503으로 닫힌다.

## 의존성과 검증

직접 의존성은 `otplib@13.5.0`, `@otplib/plugin-crypto-web@13.5.0` 두 개뿐이다. 둘 다 2026-08-21 릴리스다. otplib이 포함한 scure 플러그인·core 등은 전이 의존성이며 잠금 파일에 정확한 버전·integrity가 기록된다. 전이 의존성인 @scure/base 2.4.0은 2026-08-28, @noble/hashes 2.4.0은 2026-08-27 릴리스로 이들도 14일 이상 지났다. noble은 otplib에 포함되지만 관리자 연산에서는 web 플러그인을 명시한다. nodejs_compat은 추가하지 않는다.

일반 설치 최소 Node 버전은 전이 의존성 요구에 맞춰 20.19.0이다. node:sqlite를 사용하는 테스트는 Node 24를 권장한다. `npm ci --ignore-scripts` 후 `npm test`로 검증한다. 테스트는 메모리 DB와 모의 외부 인증만 사용하며 운영 데이터를 사용하지 않는다. TOTP 테스트 키는 공개 RFC 6238 SHA-1 벡터만 테스트 파일에 두고 이 문서나 런타임 설정에는 넣지 않는다.

2026-10-25 기준 로컬 Node 24.22.1에서 17개 테스트가 통과했으며 npm audit는 전체 취약점 0건이다. 검증 범위는 설정 오류, RFC 벡터와 ±1/±2 step, 두 요인 검증 작업량·동일 실패 구조, 헤더 전용 인증, 로그인·세션·재사용·다음 step, IP·전역 잠금, 일반 제한, 동시 소비 1회, 감사 실패 시 롤백, 세션 만료·변조·길이, 출처, 응답·로그의 민감정보 제거, Access 서명·claim·키 교체·네트워크 실패, 스키마 적용·롤백과 기본값, 공개 목록·작성·조회·정확한 TEST 행 삭제다.

2026-10-24의 기존 Pages 배포 로그에는 의존성 설치가 보이지 않고 `No build command specified. Skipping build step.`와 `Compiled Worker successfully`가 있다. 이것은 변경 전 코드의 성공 기록이며 새 의존성 설치·새 번들 성공의 증거가 아니다. 새 코드 푸시/배포 승인이 없으므로 원격 빌드를 아직 검증하지 않았다. 로컬에도 Wrangler가 없어 허용 목록 외 npm 도구를 추가 설치하지 않았으며 Pages 번들·실제 라우팅 검증은 미실행이다. 새 로그에서도 설치가 생략되어 모듈을 찾지 못하면 사용자가 Pages 빌드 명령에 `npm ci`를 설정하는 등의 조치를 해야 하며, 에이전트는 대시보드를 바꾸지 않는다.

## 한계와 미실행 검증

- 서버에 세션을 저장하지 않으므로 개별 세션을 폐기하거나 로그아웃으로 무효화할 수 없다. 유출 시 사용자가 `ADMIN_SESSION_SECRET`을 교체하면 기존 세션이 전부 무효화된다. 동일 키로 해시한 기존 IP 제한 키도 새 키와 연결되지 않는다.
- D1 상태 오류나 감사 저장 오류가 나면 5xx로 닫힌다. 5xx catch는 민감한 원본 예외를 정적 오류로 정제한 뒤 console.error(error)를 호출하므로 원본 예외 상세는 운영 로그에 남지 않는다.
- 동일 암호 연산 수를 검증했지만 네트워크와 런타임 스케줄링까지 포함한 처리시간 동일성을 증명하는 원격 측정은 하지 않았다.
- 로컬 Node 개발 서버에는 관리자 경로를 연결하지 않았다. 관리자 인증은 Pages Functions에서 제공하며, 로컬 검증은 테스트로 수행했다.
- 원격 DB 마이그레이션·원격 관리자 로그인·실제 Access 통합·원격 잠금·시크릿 이름 확인은 미실행이다. 사용자가 등록 완료를 알리고 원격 테스트용 환경 및 일회용 OTP를 제공하기 전에는 원격 관리자 테스트를 하지 않는다. 전역 잠금 원격 테스트는 항상 금지한다.
- TOTP 등록 스크립트는 작성만 했다. 실행과 인증 앱 등록 확인은 사용자가 한다.
- 공개 API는 숨김 필터를 아직 적용하지 않는다. 1단계에서는 숨김 항목을 만드는 관리자 변경 API도 없다. 관리자 화면·CSP와 숨김/복구/삭제는 다음 단계 범위다.
- 기존 정리 Worker는 hidden 조건 없이 resolved=1 및 resolved_at 한 달 경과 조건으로 게시물·댓글을 지우고, 사진을 큐에 넣어 삭제한다. 향후 숨김 게시물도 해당 조건이면 정리될 수 있다. Worker와 공유 정리 코드는 그대로다. 코드의 사진 경로 정규식 때문에 일부 사진이 있는 후보는 건너뛸 수 있으며 이 단계에서 수정하지 않았다.

## 확인한 공식 문서

- [otplib 플러그인](https://otplib.yeojz.dev/guide/plugins.html), [비동기 verify](https://otplib.yeojz.dev/api/otplib/functional/functions/verify.html), [검증 결과 step](https://otplib.yeojz.dev/api/@otplib/totp/type-aliases/VerifyResultValid.html), [guardrails](https://otplib.yeojz.dev/api/@otplib/core/utils/functions/createGuardrails.html)
- [Workers Web Crypto](https://developers.cloudflare.com/workers/runtime-apis/web-crypto/), [Pages 라우팅](https://developers.cloudflare.com/pages/functions/routing/), [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)
