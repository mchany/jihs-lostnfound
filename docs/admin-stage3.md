# 관리자 도구 3단계 결과 — UI·보안 헤더·문서

현재 작업 폴더는 처음에 소스가 없는 Git 폴더였으므로, 이전에 작성한 로컬 1·2단계 소스를 복사해 이어서 작업했다. 원본 토큰이나 시크릿 파일, 사용자 데이터 파일, Git 이력은 복사하지 않았다. 이전 결과의 관리자 헬퍼, 토큰+OTP 로그인·세션, 목록·조작·사진 API, 마이그레이션과 TOTP 설정 스크립트가 있는지 확인한 뒤 구현했다.

이번 단계는 프론트엔드·정적 페이지 제공·문서만 바꿨다. 기존 functions/, server/ 및 workers/ 파일 18개는 이전 소스와 SHA-256이 같고, server.js의 API 라우팅 본문도 동일하다. API 보존 해시는 outputs/admin-stage3-api-hashes.json에 있다. 새 npm 의존성이 없고 package.json/package-lock.json도 그대로다.

## 변경 파일

| 파일 | 요약 |
| --- | --- |
| `admin.html` | 외부 스크립트·스타일만 쓰는 관리자 화면. 비공개 로그인, 목록·검색·탭·더 보기, 상세·댓글, 긴급 삭제 대화상자, robots 메타 |
| `js/admin.js` | 헤더 전용 토큰+OTP 로그인. 제출 즉시 두 입력 삭제. 세션만 sessionStorage에 저장. 401/429/만료 정리. 목록/상세/조작·Blob 사진·삭제 보호·테마·인라인 안내 |
| `css/admin.css` | 시스템 폰트, 기존 CSS 변수·다크 모드, 360px 우선 레이아웃과 포커스·비활성 상태 |
| `_headers` | `/admin*`에 지정된 CSP, DENY, no-referrer, nosniff, no-store, noindex |
| `server.js` | 정적 allowlist에 관리자 HTML/CSS 추가. 세 관리자 페이지 별칭 제공 및 `_headers`의 헤더 반영. API 본문 변경 없음 |
| `README.md` | 설정 표, 키 생성·등록·마이그레이션 선행·접속·curl·API, TOTP 설정/복구·보안 운영·Access·로컬 지원 범위 |
| `tests/admin-ui.test.mjs` | CSP/폼 제약, 공개 내비게이션 비노출, 두 단계 영구 삭제 확인·취소 검증 |
| `.gitignore` | 이번 작업의 work/와 outputs/를 제외해 테스트 보조 서버·산출물이 배포 소스에 섞이지 않게 함 |
| `docs/admin-stage3.md` | 이 보고서 |

기존 공개 페이지·내비게이션·사이트 스타일에는 관리자 링크나 변경을 넣지 않았다. 기존 토큰·비밀번호·Turnstile·Access의 실제 값을 조회하지 않았고, TOTP 설정 스크립트와 openssl 키 생성 명령은 실행하지 않았다. 모든 브라우저 입력은 로컬 모의 서버의 무효한 테스트 자리표시자였다.

## 동작과 보안

- 로그인 입력은 네트워크 응답을 기다리기 전에 지운다. 유효하지 않은 입력·401·429·연결 실패에도 남기지 않는다. 원본 토큰과 OTP는 요청을 구성하는 동안만 메모리에 있고 저장하지 않는다. 로그인 실패 문구는 두 요인을 구분하지 않는다.
- 세션 토큰만 jihs-admin-session 키로 sessionStorage에 둔다. expiresAt은 메모리에만 유지하며 새로고침 때 기존 /session API로 다시 확인한다. localStorage를 사용하지 않는다. 로그아웃, 401, 429, 타이머 만료 시 세션·화면·진행 중 사진 요청을 정리한다.
- 모든 사진은 관리자 사진 API에 Authorization 헤더를 붙여 받아 Blob URL로 표시한다. 일반 /uploads 주소를 img src에 넣지 않는다. 이미지 로드/오류 및 목록 교체·로그아웃·페이지 종료 시 URL을 해제한다.
- 일반 삭제는 hidden과 deletableAfter로 계산해 7일 전에는 비활성화한다. 화면이 열린 동안에도 시간이 갱신된다. 두 번의 확인에 모두 항목 이름을 넣으며, 어느 단계든 취소하면 요청하지 않는다.
- 긴급 삭제는 별도 대화상자에서 '삭제'를 정확히 입력해야 전송한다. 취소·ESC·처리 후 입력을 지운다. 모든 사용자 데이터는 textContent와 DOM 생성으로만 표시한다.
- 테마는 OS 설정을 따르고 현재 페이지에서 전환할 수 있다. 인증 저장소와 혼동하지 않도록 테마도 localStorage에 저장하지 않는다. 기존 색상 변수는 그대로 사용하고 관리자 화면은 시스템 폰트를 쓴다.

## 로컬 서버 선택

허용된 대안에 따라 **로컬 서버는 관리자 도구 미지원**으로 명시했다. JSON 서버에 TOTP singleton 소비, IP/전역 잠금, 감사 트랜잭션을 별도로 이식하면 기존 D1 기반 인증을 복제해야 하므로 최소 구현 범위를 넘어선다. 단순화한 별도 인증을 추가하지 않았다.

npm start로는 관리자 화면과 보안 헤더만 미리 볼 수 있다. 실제 관리자 기능은 기존 Pages Functions API가 필요하다. ADMIN_* 환경변수를 설정해도 로컬 JSON 서버의 관리자 API가 활성화되지는 않는다. posts.json에 hidden/hiddenAt 상태를 추가하지 않았다. 이번 UI 기능 검증은 로컬 메모리 모의 API에서 했으며 운영 검증으로 간주하지 않는다.

## 검증 결과

- Node 24.22.1의 `npm test`: 기존 API 보안·회귀 29개 + 새 UI 보안/확인 4개, 총 **33개 통과**.
- `npm audit --json`: **전체 취약점 0건**. 새 의존성 없음.
- 실제 로컬 JSON 서버에서 `/admin`, `/admin.html`, `/admin/` 모두 HTTP 200. Content-Security-Policy, X-Frame-Options, Referrer-Policy, X-Content-Type-Options, Cache-Control, X-Robots-Tag의 지정 값을 확인했다. 결과는 outputs/admin-stage3-headers.json이다.
- 인앱 브라우저의 360×800 뷰포트에서 로그인·목록·탭·검색·더 보기·상세·댓글 숨김/복구·게시물 숨김/복구·긴급 삭제 입력 검증을 수행했다. document scrollWidth는 345px, viewport는 360px로 가로 넘침이 없었다. 라이트·다크 테마와 로그아웃 버튼 줄바꿈을 확인했다.
- 상세 본문에 넣은 HTML 공격 문자열이 실행되지 않고 문자로 표시되었다. 일반 삭제의 두 확인·각 단계 취소는 실제 UI 함수를 호출하는 단위 테스트로 확인했다. 인앱 브라우저는 native confirm을 자동 처리해 두 대화상자의 수동 취소를 브라우저에서 각각 확인하지는 못했다.
- 401 및 로그인 전/후 429에서 로그인 안내와 sessionStorage 키 삭제를 확인했다. 2초 만료 모의 응답으로 타이머 만료 후 로그인 화면 복귀와 세션 제거도 확인했다.
- 모의 페이지의 테스트 전용 계측에서 sessionStorage 키는 세션 키 하나, localStorage 항목은 0개, 원본 토큰·OTP 저장은 false였다. 입력 DOM 값은 비었고 사진 src는 Blob URL이었다. UI 동작 후 URL 생성/해제 수가 모두 15개로 같았다. 브라우저 오류 이벤트와 수집된 콘솔 error는 0건이었다.
- 코드 검색과 정적 테스트에서 새 HTML의 인라인 script/event/style, 사용자 입력의 innerHTML/outerHTML/insertAdjacentHTML, localStorage, console 출력이 없음을 확인했다.

### CSP 검증 환경의 영향

실제 UI 소스에는 인라인 스타일이 없지만, 인앱 브라우저가 codex-browser-sidebar-comments-root라는 주석 UI를 인라인 스타일로 삽입한다. 이 외부 도구 스타일 한 건이 style-src-elem에 차단되는 것을 테스트 계측으로 관찰했다. 수집된 페이지 console error는 없었고 자체 페이지의 오류도 없었다. 이를 숨기거나 CSP를 unsafe-inline로 완화하지 않았다. 확장·주석 도구 없는 실서비스 브라우저에서 CSP 오류 0건인지 배포 후 다시 확인해야 한다.

## 수동 단계와 미실행 검증

1. README의 절차대로 운영자가 두 토큰을 직접 만들고 TOTP 설정 스크립트를 직접 실행한다. 두 인증 기기 등록과 비밀번호 관리자 백업, 키 분실 시 복구 절차도 README에 있다. 실제 키 생성·앱 등록·복구는 실행하지 않았다.
2. 운영 마이그레이션을 코드 배포보다 먼저, SQL 전문 검토·백업·승인 후 적용한다. 시크릿 등록과 코드 푸시·배포는 각 승인 후 진행한다. 이번 로컬 UI 작업을 원격 작업 승인으로 간주하지 않았다.
3. Pages 의존성 설치/번들 로그와 세 관리자 페이지 별칭의 실제 Pages 리다이렉트·헤더를 확인한다. 로컬 결과는 세 경로 모두 검증했지만 Cloudflare 배포 결과는 아니다. `_headers`는 정적 응답용이며 Functions 응답에는 자동 적용되지 않는다. 관리자 페이지는 정적 파일이고 관리자 API는 기존 헤더 처리를 유지한다.
4. 실제 인증 앱·휴대폰 키패드·Access 및 pages.dev 동작, 실제 D1/R2를 연결한 UI 전체 흐름과 공개 사진 404는 배포 후 TEST 데이터로 확인해야 한다. 현재는 2단계 SQLite/R2 모의 통합 테스트와 UI 모의 API 결과를 구분해 제공한다.
5. 후속 요청에 따라 기존 로컬 2단계 커밋 e4c434b8c7ac008eb31086e08fb9e946e402e059의 이력을 가져와 admin-stage3-ui 브랜치에 3단계 변경을 별도 로컬 커밋한다. Git 메타데이터 쓰기는 승인된 권한으로 처리하며 작업 파일은 유지했다. GitHub 푸시나 Production 배포는 하지 않았다.

## 발견했지만 바꾸지 않은 기존 문제·한계

- 공개 사진의 기존 1년 캐시 때문에 숨긴 사진의 즉시 차단을 보장하지 못한다. R2 삭제 실패로 고아 사진이 남고 참조 없는 사진은 기존 공개 경로에서 조회될 수 있다. UI에서는 공개 사진 URL을 사용하지 않지만 서버 정책 자체는 그대로다.
- 기존 Cron은 hidden을 검사하지 않아 resolved_at이 한 달 지난 숨김 게시물을 관리자 7일 보호와 별도로 정리할 수 있다.
- 기존 로컬 JSON 서버의 최상위 5xx catch에는 console.error가 없다. 이번 지시가 API 수정 대신 보고를 요구하므로 API 처리부는 고치지 않았다.
- 서버에 저장하지 않는 세션은 개별 폐기가 불가능하다. UI 로그아웃은 브라우저 저장만 지우며 운영 유출 시 키 교체·재배포가 필요하다.

## 참고 문서

- [Cloudflare Pages _headers](https://developers.cloudflare.com/pages/configuration/headers/)
- [Pages Access 및 pages.dev 주의점](https://developers.cloudflare.com/pages/platform/known-issues/#enable-access-on-your-pagesdev-domain)
