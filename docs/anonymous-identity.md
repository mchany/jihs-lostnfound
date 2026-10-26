# 익명 식별 쿠키 기반

최신 원격 main `3614452ff37c27d1952750cf61f14609d3fe97ef`를 기준으로 쿠키 발급·검증·브라우저 저장 확인만 추가한다. 익명 식별 값은 브라우저 쿠키에 저장하며 D1이나 JavaScript 저장소에 새 HMAC 식별 행을 만들지 않는다. HMAC은 서명 검증에만 사용한다.

발급 기반의 후속 작업으로 공개 글·댓글의 작성자 식별·이용자 차단·비밀번호 입력 제한·신고 중복과 횟수 제한에 쿠키 ID를 연결했다. 정책과 구 IP/HMAC 시스템 폐기는 [비밀번호 제한](password-attempt-limits.md), [신고](content-reports.md), [이용자 차단](user-blocks.md) 문서를 따른다. 관리자 로그인 인증은 별도다. 기존 HMAC 기록을 쿠키로 역변환하거나 과거 작성자를 추정해 연결하지 않는다.

## 의존성과 코드

- `cookie@1.1.1`을 정확한 버전으로 고정한다. 최신 2.0.1은 Node.js 22 이상을 요구하므로 기존 프로젝트의 Node.js 20.19 이상 지원을 유지하기 위해 1.x의 최신 릴리스를 사용한다.
- `server/anonymous-identity.js`: 공통 발급·검증 로직. `cookie`의 `parseCookie()` 및 `stringifySetCookie()`를 실제 HTTP 헤더 파싱·직렬화에 사용한다. 암호화 연산은 Web Crypto를 사용한다.
- `functions/api/identity.js`: Pages의 `POST /api/identity` 엔드포인트.
- `server.js`: 로컬 Node 서버에 같은 엔드포인트를 연결한다.
- `public/js/anonymous-identity.js`: 브라우저에서 발급 후 재전송으로 저장을 확인한다. 홈페이지와 상세 페이지가 이 모듈을 로드한다.

## 쿠키와 서명

운영 이름은 `__Host-jihs-anon`이다. 쿠키 값은 다음 네 부분이다.

```text
v1.<32바이트 난수의 base64url ID>.<만료 Unix 초>.<HMAC-SHA256 서명>
```

서명 입력은 `JSON.stringify(['anonymous-identity:v1', 요청 origin, 임의 ID, 만료 시각])`이다. 임의 ID는 `crypto.getRandomValues()`로 생성한다. 서명은 `crypto.subtle.verify()`로 검증한다. 원문 IP, User-Agent, 브라우저가 임의로 보낸 사용자 ID를 생성 기준으로 사용하지 않는다.

속성은 `Secure; HttpOnly; SameSite=Strict; Path=/`이며 Domain을 지정하지 않는다. Max-Age는 180일이고 Expires도 같은 시각으로 설정한다. 유효한 쿠키는 만료까지 30일 이하가 남았을 때 **같은 임의 ID**로 180일 연장한다. 갱신 후 서명·만료 시각은 바뀌지만 ID는 유지된다. 브라우저 자체 정책이나 사용자 삭제 때문에 쿠키가 더 일찍 사라질 수 있다.

서명·버전·형식·만료·요청 origin이 맞지 않는 토큰은 식별자로 인정하지 않고 새로운 쿠키를 발급한다. 만료 시각을 늘리거나 ID를 임의로 수정해도 기존 식별자로 인정되지 않는다. 다른 도메인·포트에서 발급된 토큰도 재사용할 수 없다. 같은 이름의 중복 쿠키나 8KiB를 넘는 Cookie 헤더는 모호한 입력으로 거절한다.

쿠키는 암호화된 개인정보나 로그인 토큰이 아니다. 사이트 내 익명 브라우저 식별자이며 물리적 기기·학생의 신원을 보장하지 않는다. 쿠키 삭제·시크릿 창·다른 브라우저에서는 새 ID를 발급받을 수 있고, 같은 브라우저 프로필을 공유하면 같은 ID를 사용한다.

## API와 저장 확인

`POST /api/identity`는 본문을 요구하지 않는다. Origin이 요청 origin과 일치해야 하고 Sec-Fetch-Site가 있으면 `same-origin`이어야 한다. 운영에서는 HTTPS만 허용한다. 외부에서 사용자 ID를 지정하거나 발급 값을 조회하는 API는 제공하지 않는다.

| 상황 | 응답 |
| --- | --- |
| 쿠키 없음·인정할 수 없는 토큰 | 201 + Set-Cookie, confirmed=false |
| 유효한 쿠키 재전송 | 200, confirmed=true |
| 유효한 쿠키 갱신 | 200 + Set-Cookie, confirmed=true, ID 유지 |
| GET·HEAD·PUT 등 | 405, Allow: POST |
| 요청 출처 불일치·누락 | 403 |
| 운영 HTTP 또는 모호한 쿠키 입력 | 400 |
| 전용 시크릿 누락·오류 | 503, ANONYMOUS_ID_UNAVAILABLE |

응답 본문은 `ok`, `confirmed`, `expiresAt`만 포함한다. 쿠키 ID·서명·전체 토큰은 반환하거나 로그에 기록하지 않는다. 응답에 `no-store`, CDN용 `no-store`, `Vary: Cookie`, `nosniff`를 설정하고 CORS 허용 헤더를 추가하지 않는다.

브라우저는 `credentials: 'same-origin'`, `cache: 'no-store'`, `redirect: 'error'`로 요청한다. 최초 발급 응답을 받은 것만으로 저장되었다고 판단하지 않는다. 두 번째 요청에서 쿠키가 돌아와 confirmed=true여야 완료한다. 두 번 모두 confirmed=false이면 쿠키 허용 안내 오류를 반환하고 자동 재시도를 멈춘다. 각 요청은 응답 본문 읽기까지 10초의 제한을 둔다.

`ensureAnonymousIdentity()`는 진행 중인 요청만 합친다. 완료 후 다시 호출하면 쿠키를 재검증하므로 중간에 쿠키가 삭제되어도 오래된 성공 결과를 재사용하지 않는다. 실패 후 명시적으로 다시 호출할 수 있다. Web Locks를 지원하는 브라우저에서는 같은 origin의 여러 탭이 초기 발급을 순서대로 처리한다. 미지원 브라우저에서는 같은 탭의 중복 호출만 합치며, 첫 발급 시 여러 탭이 동시에 열리면 식별자가 한 번 교체될 수 있다.

페이지를 열면 백그라운드에서 준비하며 실패해도 그 자체로 팝업을 표시하지 않는다. 새 글·댓글, 비밀번호를 확인하는 수정·삭제·찾음 변경과 신고 요청은 API 모듈이 쿠키 준비 완료를 기다린다. 브라우저가 쿠키 저장을 차단하면 이 요청은 안내 오류로 중단한다. 발급 자체에 Turnstile을 추가하지 않는다. 서버의 이용자 차단 미들웨어는 유효한 쿠키가 차단된 경우 공개 조회·발급 API·관리자·정적 파일도 403으로 거절한다. 쿠키 없는 첫 방문은 허용한다.

작성·비밀번호·신고 API와 차단 미들웨어의 `readAnonymousIdentity()`는 검증만 수행하고 쿠키를 발급·갱신하지 않는다. 유효하지 않은 쿠키에 임의 ID나 공용 IP 버킷을 제공하지 않으며, 428을 받은 프런트에서 별도의 준비 흐름을 최대 한 번 다시 실행한다.

## 시크릿과 실행

시크릿 이름은 **`ANONYMOUS_ID_SECRET`**이다. 최소 32자이며 암호학적 난수 32바이트 이상으로 생성한 값을 권장한다. 모든 인스턴스·재배포에서 같은 값을 유지해야 기존 쿠키를 검증할 수 있다. PASSWORD_PEPPER나 관리자 키를 재사용하거나 기본 키로 대체하지 않는다. Pages의 전체 사이트 차단 미들웨어도 이 키가 필요하므로 누락 시 전체 요청이 503으로 중단된다. 관리자 차단을 제공하지 않는 로컬 JSON 서버의 공개 조회는 계속 가능하다.

운영 활성화 시 Cloudflare Pages의 해당 환경에 이 이름으로 시크릿을 등록해야 한다. 운영 시크릿·바인딩 변경이나 코드 배포는 수행하지 않았다. 발급 자체에 SQL 마이그레이션은 없으며 후속 이용자 차단의 작성자·차단 테이블은 2026-10-26 사용자 요청으로 운영 D1에 적용했다. [적용 기록과 다른 DB 마이그레이션 안내](user-blocks.md)를 따른다. 키를 교체하면 이전 쿠키는 유효하지 않아 새 ID를 발급한다. 여러 서명 키를 동시에 허용하는 키 교체 기능은 이번 범위에 없다.

로컬 PowerShell에서 메모리 환경변수에 새 키를 만들고 실행하는 예시:

```powershell
$env:ANONYMOUS_ID_SECRET = node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('base64url'))"
npm start
```

이 명령은 매번 새 키를 만든다. 로컬 재시작 후에도 같은 쿠키를 유지하려면 기존 환경변수 값을 그대로 사용한다. 비밀 값을 저장소·공유 문서·로그에 넣지 않는다.

로컬 HTTP는 명시적인 개발 모드에서 localhost·127.0.0.1·[::1]에만 허용한다. 이때 별도의 `jihs-anon-dev` 이름을 사용하고 Secure 속성만 제외한다. 개발용 쿠키는 운영 이름으로 인정하지 않으며, 운영 Pages 핸들러는 이 HTTP 예외를 켜지 않는다. 개발 서버도 임의 외부 HTTP 호스트에서는 발급하지 않는다.

## 검증

발급 기반 추가 시 `npm test` 131개, 비밀번호 전환 후 136개, 신고 전환 후 144개, 이용자 차단 전환 후 전체 163개가 통과했다. 아래 11개 발급 기반 검증도 포함한다.

- 발급 쿠키 속성·256비트 난수·응답에서 식별자 제외·D1 미사용
- 같은 IP의 서로 다른 브라우저, 네트워크 변경 후 유지, 서명 검증과 고정 키의 독립 인스턴스
- 갱신 시 ID 유지, 만료·변조·다른 origin 토큰 거부
- 메서드·요청 출처·HTTP·중복 쿠키·시크릿 오류
- 브라우저 재전송 확인, 쿠키 차단 시 최대 2회, 재시도, Web Locks 탭 직렬화
- 격리된 로컬 HTTP 서버의 발급·재전송·재시작과 설정 누락 시 다른 API 이용

Wrangler 4.152.0의 Pages Functions 번들 컴파일도 통과했다. 생성된 번들을 Node에서 직접 실행해 새 경로의 라우팅·cookie 패키지 포함·서명 발급·재전송 확인·405·503 응답을 추가 확인했다. 이는 운영 배포나 네이티브 workerd 실행 검증과 구분한다.

참고: [cookie 패키지](https://www.npmjs.com/package/cookie), [cookie API 문서](https://github.com/jshttp/cookie), [쿠키 속성](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie).
