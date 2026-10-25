# 관리자 등록·ID 로그인

## 이용 흐름

기본 화면은 ID·비밀번호·OTP 로그인이에요. **새로 등록**을 누르면 발급 토큰·OTP 확인 화면으로 바뀌고, 확인 후 5분 안에 사용할 ID·비밀번호를 설정해요. 완료되면 바로 15분 세션으로 로그인돼요. 이후에는 설정한 ID·비밀번호와 같은 인증 앱의 새 코드를 사용해요.

ID는 소문자 영문으로 시작하는 영문·숫자 3~32자예요. 비밀번호는 제어 문자 없이 12~128자로 정해요. unknown·unregistered는 감사 시스템용 ID이고, admin은 기존 관리자에게 예약돼 있어요. 등록된 토큰으로 두 번째 계정을 만들거나 ID 로그인을 우회할 수 없어요.

등록 권한은 일반 세션과 다른 형식·서명 용도를 사용하고 메모리에만 보관해요. 일반 관리자 API에 사용할 수 없고, 새로고침·취소·만료 시 폐기해요. 계정 생성과 등록 감사·권한 소비를 D1 배치로 처리해 동시 요청에서도 계정 하나만 만들어요. 새 등록 권한을 발급받으면 앞서 발급된 같은 토큰의 권한은 무효가 돼요.

## 기존 관리자 유지

- 기존 ADMIN_TOKEN·ADMIN_TOTP_SECRET·ADMIN_SESSION_SECRET을 교체하거나 새로 만들지 않아요.
- 현재 관리자도 기존 토큰과 현재 인증 앱으로 새로 등록을 진행해요. 로그인 ID와 비밀번호만 추가해요.
- 기존 admin_totp_state(id=1)의 last_step을 그대로 사용해 OTP 재사용 방지가 이어져요. 마이그레이션은 값을 초기화하거나 복사하지 않아요.
- 등록 전의 기존 토큰 로그인 API는 유지해요. 기존 관리자가 계정을 등록하면 토큰 로그인을 중단하고 ID·비밀번호·OTP를 사용해요.
- 이미 발급된 기존 세션은 남은 최대 15분 동안 유지하고 등록 후에는 해당 계정의 ID로 감사를 연결해요. 계정의 enabled=0 또는 auth_version 증가 시 기존 형식 세션도 거부해요.
- 과거 감사는 기존 관리자 표기 admin으로 남고, 새로 성공한 로그인·변경 감사는 선택한 ID를 actor_id에 기록해요. 인증에 실패한 요청은 사람을 확인하지 못했으므로 actor_id=unknown으로 기록해요. 계정 선택 전의 등록 확인은 unregistered예요.

## 설정

기존 시크릿 세 개는 계속 필요해요. 기존 PASSWORD_PEPPER·Turnstile·공개 DB/R2는 조회·변경하지 않아요.

새 계정 비밀번호를 위해 **ADMIN_PASSWORD_PEPPER**가 필요해요. 운영자가 개인 터미널에서 아래 명령을 한 번 실행해 독립적인 값을 만들어요. 에이전트는 실행·조회·설정하지 않아요.

```sh
openssl rand -base64 32
```

Windows에서 OpenSSL이 없다면 설치된 Node.js로 같은 길이의 난수를 직접 만들 수 있어요. 이 명령도 에이전트는 실행하지 않아요.

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
```

Cloudflare 대시보드 → Workers & Pages → jihs-lostnfound → Settings → Variables and Secrets에서 Production의 **암호화된 Secret**으로 추가해요. 최소 32자이며 기존·개인별 토큰·TOTP·세션 키와 달라야 해요. Preview와 wrangler.toml vars에는 넣지 않아요. 이 키는 비밀번호 검증에 사용하므로 잃거나 교체하면 기존 비밀번호를 다시 설정해야 해요. 세션 키 교체와 구분하고 비밀번호 관리자에 백업해요.

추가 관리자는 운영자가 `node scripts/admin-credentials-setup.mjs`를 직접 실행해 토큰·TOTP를 만들고 출력된 개인별 이름을 Production Secret으로 추가해요. 기존 관리자 세 이름을 덮어쓰지 않아요. 각 관리자는 자신의 토큰과 앱으로 새로 등록하고 ID·비밀번호를 선택해요. 등록 후 추가 관리자의 ADMIN_TOKEN_<발급 ID>는 제거할 수 있지만 개인 TOTP Secret은 유지해요. 기존 루트 ADMIN_TOKEN은 fail-closed 설정 검증을 위해 유지해요. 동시에 설정된 초대 토큰은 기존 관리자 포함 최대 24개예요.

## 비밀번호 저장

평문 비밀번호·초대 토큰·TOTP 키는 ADMIN_DB에 저장하지 않아요. 계정에는 독립적인 16바이트 salt와 비밀번호 검증자만 저장해요. PBKDF2-HMAC-SHA256 100,000회 후 독립적인 ADMIN_PASSWORD_PEPPER로 HMAC-SHA256을 적용해요. 새 npm 패키지나 nodejs_compat 없이 Web Crypto만 사용해요.

Cloudflare workerd의 현행 생산 환경 반복 횟수 제한은 [공식 소스의 변경 제안](https://github.com/cloudflare/workerd/pull/7550)으로 확인했어요. OWASP가 권장하는 PBKDF2-SHA256 600,000회보다 낮은 값이며, 이 구현이 그 반복 횟수 기준을 충족한다고 주장하지 않아요. DB만 유출됐을 때의 검증자 공격을 막기 위해 별도의 서버 전용 pepper를 반드시 요구해요. [OWASP 비밀번호 저장 안내](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)와 [Workers Web Crypto](https://developers.cloudflare.com/workers/runtime-apis/web-crypto/)를 참고해요. 실제 Cloudflare 계정의 CPU 예산에서 처리 시간·초과 여부를 배포 후 확인해야 하며, 확인을 위해 해시 비용을 임의로 낮추지 않아요.

## ADMIN_DB 마이그레이션

신규 설치용 schema.sql과 기존 DB에 적용할 migration을 구분해요. 0001까지 적용된 기존 ADMIN_DB에 0002를 한 번 추가하는 절차예요. 최신 schema.sql을 재실행하는 것으로 ALTER를 대신하지 않아요. 이 프로젝트의 운영 ADMIN_DB에는 2026-10-25 사용자 승인 후 0002를 적용했으며, 기존 감사·OTP step·제한 상태와 공개 게시물·댓글 행 수를 보존한 것을 확인했어요. **해당 운영 DB에는 0002를 다시 실행하지 않아요.** 계정 코드의 Production 반영은 별도 PR 머지·배포 단계예요.

파일: `cloudflare/admin/migrations/0002_admin_accounts.sql`.

- admin_accounts: 선택한 로그인 ID·발급 ID 연결·salt·검증자·활성 상태·인증 버전.
- admin_identity_totp_state: 추가 관리자별 마지막 성공 OTP 단계. 기존 관리자는 원래 singleton을 계속 사용.
- admin_registration_tickets: 5분 등록 권한의 일회용 상태.
- admin_actions: actor_id·event_type 컬럼과 식별 인덱스 추가. 기존 CHECK·status·감사 행은 유지.

운영 적용 전에 SQL 전문·행 수·현재 OTP step·북마크를 읽고 승인받아요. **기존 공개 DB에는 실행하지 않고 ADMIN_DB에만**, 코드 배포보다 먼저 한 번 적용해요.

```sh
npx wrangler d1 execute ADMIN_DB --env production --remote --file cloudflare/admin/migrations/0002_admin_accounts.sql
```

이미 직접 SQL로 적용한 데이터베이스는 같은 파일을 다시 실행하지 않아요. 이 프로젝트는 과거 마이그레이션 이력 테이블 없이 파일을 직접 실행했으므로 migrations apply 전에 실제 적용 기록을 먼저 맞춰야 해요.

코드 롤백은 새 테이블·컬럼을 그대로 두고 이전 정상 Pages 배포로 되돌리는 방식을 우선해요. `cloudflare/admin/rollbacks/0002_admin_accounts.sql`은 이번에 추가한 상태·계정과 컬럼만 제거하는 참고 파일이며, 등록 계정과 새 식별 정보가 사라져요. 별도 승인을 받지 않고 실행하지 않아요. 기존 TOTP singleton·기존 감사·기존 제한·게시물 DB·R2는 제거하지 않아요.

## API

| 경로 | 인증·동작 |
| --- | --- |
| POST /api/admin/register/start | Authorization의 발급 토큰 + X-Admin-OTP → 5분 registrationToken |
| POST /api/admin/register/complete | Authorization의 registrationToken + JSON id·password → 계정 생성·15분 세션 |
| POST /api/admin/login | JSON id·password + X-Admin-OTP → 15분 세션 |
| GET /api/admin/session | 세션 → 만료 시간·adminId, 계정 활성 상태·버전 검사 |
| 나머지 관리자 API | 세션 필수, actor_id는 검증된 로그인 ID |

원래 세 시크릿의 fail-closed·Cloudflare Access·출처 검사·IP/전역 잠금·일반 제한은 유지해요. 새 비밀번호 시크릿이 없으면 계정 등록·ID 로그인은 503이며, 아직 계정으로 전환하지 않은 기존 관리자의 토큰 API는 유지돼요. 추가 관리자 TOTP 설정이 잘못됐거나 제거되면 해당 계정의 인증은 거부해요.

ID·비밀번호·OTP의 어떤 조합이 틀려도 로그인은 같은 401이에요. 유효하지 않은 ID도 같은 비용으로 비밀번호 검증과 OTP 검증을 수행해요. 로그인 실패 5회로 IP가 10분 잠기며 전역 제한은 원격에서 시험하지 않아요. 성공한 OTP 단계는 등록 확인과 이후 로그인 사이에도 재사용할 수 없으므로 다음 코드를 기다려요.

## 프론트엔드

새로 등록을 선택하면 토큰·OTP 화면으로 이동하고 확인 후 ID·비밀번호 설정 화면을 보여줘요. 모든 인증 입력은 제출 전에 value를 지우며 URL·DOM 속성·콘솔에 넣지 않아요. 등록 권한은 페이지 메모리에만, 최종 세션 토큰은 sessionStorage에만 두고 localStorage는 사용하지 않아요. 작업 화면에는 현재 로그인 ID와 만료 시간을 표시해요. 새 UI는 기존 CSP·같은 출처 파일·다크 모드·휴대폰 세로 화면 레이아웃을 유지해요.

## 배포 순서와 남은 검증

1. 로컬 테스트·Functions 번들·보안 검색·모의 API 화면 검증을 완료해요.
2. 운영자가 독립적인 ADMIN_PASSWORD_PEPPER를 Production에 직접 추가해요. 값은 채팅에 보내지 않아요. 에이전트는 이름만 확인해요.
3. 승인 후 ADMIN_DB에 0002를 한 번 적용하고 기존 감사 건수·OTP step·제한 상태를 재확인해요.
4. 승인 후 작업 브랜치만 푸시하고 Preview에는 GET/HEAD만 보내요. Preview에는 관리자 설정이 없어 session은 503이어야 해요.
5. PR 생성·머지는 사용자가 해요. Production 배포 후 관리자 화면·헤더·기존 공개 API·관리자 401을 확인해요.
6. 실제 계정 등록과 ID·비밀번호·OTP 입력은 운영자가 직접 진행해요. 실제 사용자 시크릿·비밀번호를 에이전트에게 공유하지 않아요. 필요한 운영 데이터 테스트는 기존 TEST 전용 규칙을 따라요.

현재 로컬 JSON 서버는 관리자 API 미지원이에요. 로컬 SQLite API 검증·모의 API 브라우저 검증과 실제 Cloudflare 동작은 구분해요. Windows workerd 런타임 미검증 예외는 기존과 같아요. 비밀번호 재설정·계정 관리 UI·다른 역할 권한은 이번 범위에 포함하지 않아요. 계정 상태 변경·비밀번호 복구·pepper 교체가 필요하면 별도 운영 절차와 승인을 거쳐요.
