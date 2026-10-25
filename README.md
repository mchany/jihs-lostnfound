# 중일분실물DB
![Student Project](https://img.shields.io/badge/STUDENT-PROJECT-0ea5e9?style=for-the-badge&logo=bookstack&logoColor=white)
[![Live Demo](https://img.shields.io/badge/LIVE_DEMO-ONLINE-2ea043?style=for-the-badge&logo=googlechrome&logoColor=white)](https://jihs-lostnfound.pages.dev)
![Cloudflare Pages](https://img.shields.io/badge/CLOUDFLARE_PAGES-F38020?style=for-the-badge&logo=cloudflarepages&logoColor=white)

분실·습득 게시판, 상세 페이지, 댓글 기능을 제공하는 학교 분실물 관리 사이트입니다. 로컬 개발은 Node.js 서버를 사용하고, Cloudflare Pages 배포에서는 Pages Functions가 API를 처리, D1과 R2에 게시물·댓글·사진을 저장하며, Workers가 게시물 Cron 자동삭제를 실시합니다.

## 로컬 실행

설치에는 Node.js 20.19 이상이 필요하며, SQLite 테스트에는 Node.js 24를 권장해요. 먼저 `npm ci`를 실행한 뒤 이 폴더에서 실행해요.

```sh
npm start
```

브라우저에서 `http://localhost:3000`을 여세요. 로컬 게시물과 사진은 `data/posts.json` 및 `uploads/`에 저장됩니다.

## Cloudflare Pages 배포

### 1. Pages 프로젝트 만들기

먼저 해당 저장소를 포크합니다. 그 뒤 Cloudflare 대시보드에서 Workers & Pages → Create application → Pages → Connect to Git을 선택하고 포크한 저장소의 `main` 브랜치를 연결합니다. 빌드 출력 디렉터리는 `.`로 설정해요. 관리자 기능의 otplib 의존성 설치와 Functions 번들이 빌드 로그에서 성공하는지 확인해 주세요. 설치가 생략되면 운영자가 빌드 명령에 `npm ci`를 설정하는 등의 조치를 해야 해요. 설정을 바꾸기 전에 현재 로그와 프로젝트 설정을 확인해 주세요. 저장소의 `wrangler.toml`은 Pages 설정 파일입니다.

### 2. D1 데이터베이스 만들기

Workers & Pages → D1 SQL Database에서 `jungil-lost-and-found` 데이터베이스를 만듭니다. D1 콘솔에서 [`cloudflare/schema.sql`](cloudflare/schema.sql)을 실행합니다.

### 3. R2 버킷 만들기

R2 Object Storage에서 `jungil-lost-and-found-images` 버킷을 만듭니다. 사진은 R2에 비공개로 저장되고 Pages Function이 `/uploads/...` 경로로 전달하므로 공개 버킷이나 공개 도메인이 필요하지 않습니다.

### 4. Pages Function에 리소스와 secret 연결

Pages 프로젝트의 Settings → Functions → Bindings에서 두 바인딩을 추가합니다.
*wrangler.toml을 직접 수정해야 할 수 있습니다.

- D1 database: 변수 이름 `DB`, 위에서 만든 데이터베이스 선택
- R2 bucket: 변수 이름 `IMAGES`, 위에서 만든 버킷 선택

Settings → Variables and Secrets에서 `PASSWORD_PEPPER`를 Secret으로 추가합니다. 값은 32자 이상의 임의 문자열로 만들고 GitHub에 커밋하거나 공개하지 마세요. 이 키는 게시물과 댓글 비밀번호 해시에 사용됩니다. Production 환경에 리소스와 secret을 연결한 뒤 프로젝트를 다시 배포합니다. 미리 보기 배포에서도 확인하려면 Preview 환경에도 같은 설정을 연결하세요.

이제 Cloudflare가 제공하는 `*.pages.dev` 주소에서 게시물을 등록해 확인합니다. GitHub Pages 주소는 정적 파일만 제공하므로 API는 실행하지 않습니다. Cloudflare 배포 확인 후 Pages 주소를 새 서비스 주소로 바꾸거나, 사용자에게 Cloudflare 주소를 공유하세요.

## 자동 삭제 Worker

`workers/resolved-post-cleanup/`은 Cron Trigger로 정기 실행되는 별도 Worker입니다. '주인을 찾았어요'로 처리된 게시물 중 한 달이 지난 것을 찾아 D1에서 삭제하고, 연결된 R2 사진도 함께 지웁니다.

- **대상**: `resolved = 1`이고 resolved_at이 한 달 전 이하인 게시물(달력 기준). hidden 조건이 없어 숨김 항목도 후보가 돼요. 관리자 API의 7일 보호 규칙은 이 기존 Worker에는 적용되지 않아요.
- **삭제 범위**: D1 게시물 행, 댓글(`ON DELETE CASCADE`), R2 사진
- **바인딩**: Pages 프로젝트와 같은 D1(`DB`)과 R2(`IMAGES`) 사용

Pages Functions는 Cron Trigger를 지원하지 않아서 Worker를 따로 두었습니다.

## 코드 구성

- `admin.html`, `js/admin.js`, `css/admin.css`: 관리자 UI
- `_headers`: `/admin*`의 CSP·보안 헤더
- `functions/_shared/admin.js`: TOTP·세션·Access·제한·감사 헬퍼
- `functions/_shared/admin-moderation.js`, `functions/api/admin/`: 관리자 API와 사진 조회
- `functions/_shared/photos.js`: 사진 삭제 공용 헬퍼
- `scripts/admin-totp-setup.mjs`: 사용자가 직접 실행하는 TOTP 설정 도구
- `cloudflare/migrations/`, `cloudflare/rollbacks/`: 승인 후 적용할 마이그레이션·롤백
- `tests/`: 로컬 SQLite API 회귀·보안 검증
- `docs/admin-stage1.md`, `docs/admin-stage2.md`, `docs/admin-stage3.md`: 단계별 작업·검증 기록
- `js/`: 브라우저 UI와 API 호출 모듈
- `server/`: 로컬 Node 서버의 저장, 입력 검증, 비밀번호 모듈
- `workers/resolved-post-cleanup/`: 해결된 게시물 자동 삭제 Worker
- `functions/api/`: Cloudflare Pages 게시물 API
- `functions/uploads/`: R2 사진 조회 API
- `cloudflare/schema.sql`: D1 테이블 구성
- `server.js`: 로컬 개발 서버
- `wrangler.toml`: Cloudflare Pages 설정

## 설정 값

Cloudflare Pages 배포에는 아래 바인딩과 환경 변수가 필요합니다. 시크릿 값은 저장소에 커밋하지 않습니다.

| 이름 | 종류 | 용도 |
| --- | --- | --- |
| `DB` | D1 바인딩 | 게시물·댓글 저장 |
| `IMAGES` | R2 바인딩 | 사진 저장 |
| `PASSWORD_PEPPER` | 시크릿 | 비밀번호 해시 |
| `TURNSTILE_SECRET_KEY` | 시크릿 | 게시 시 봇 검증 |
| `TURNSTILE_SITE_KEY` | 시크릿 | Turnstile 위젯 표시 |
| `ADMIN_TOKEN` | 시크릿 | 관리자 로그인용 토큰, 최소 32자 |
| `ADMIN_SESSION_SECRET` | 시크릿 | 15분 세션 서명용 키, 최소 32자 |
| `ADMIN_TOTP_SECRET` | 시크릿 | 2요소 로그인용 TOTP Base32 키, 디코딩 후 최소 20바이트 |
| `ACCESS_TEAM_DOMAIN` | 선택 변수 | Cloudflare Access 팀 호스트 이름(스킴·경로 제외) |
| `ACCESS_AUD` | 선택 변수 | Cloudflare Access 애플리케이션의 AUD |

세 관리자 시크릿은 모두 서로 달라야 해요. 하나라도 없거나 형식·길이·중복 조건을 만족하지 않으면 관리자 API가 503으로 비활성화돼요. `ACCESS_*`는 둘 다 없으면 검증을 건너뛰고, 하나만 설정하면 503을 반환해요. 실제 값은 코드·문서·로그에 넣지 않아요.

## 사용

- 분실 게시물은 분실 장소만 입력하고, 습득 게시물은 습득 장소와 보관 장소를 입력합니다.
- 게시물 게시 전 Cloudflare Turnstile을 완료/통과해야 게시가 가능합니다.
- 간단 설명은 목록에 표시하고 상세 설명은 게시물 상세 페이지에서 확인합니다.
- 분실 게시물에는 닉네임과 비밀번호를 설정해 댓글을 달 수 있으며, 댓글 작성자는 닉네임과 비밀번호로 댓글을 수정·삭제할 수 있습니다.
- 수정, 삭제, '주인을 찾았어요'는 게시물 등록 시 설정한 비밀번호로 확인합니다.
- '주인을 찾았어요' 처리 후 한달이 지난 게시물은 자동 삭제됩니다.
- 다크 모드는 테마 버튼으로 전환합니다.

## 이미지 및 로고 이용 안내

이 저장소의 소스 코드는 별도 표시가 없는 한 MIT License를 따릅니다. MIT License는 이미지와 로고에는 적용되지 않습니다.

`school-emblem.png`, `school-emblem-dark.png`, `thumbnail.png` 등 저장소에 포함된 로고와 이미지는 각 저작권자 또는 권리자에게 권리가 있습니다. 저장소에 포함되어 있다는 사실만으로 해당 자료의 복제, 수정, 재배포 또는 상업적 이용을 허가하는 것은 아닙니다.

이 자료를 이용하려면 해당 권리자로부터 허가를 받거나, 자료별로 명시된 별도 라이선스를 확인해 주세요. 권리 및 이용 허가 여부가 확인되지 않은 자료는 허가 없이 재사용하지 마세요.

## 이미지 및 로고 출처

| 파일 | 출처 | 권리자 | 이용 조건 |
|---|---|---|---|
| `school-emblem.png` | [중일고등학교](https://jungilhs.djsch.kr) | [Copyrightⓒ 중일고등학교. All rights reserved.](https://jungilhs.djsch.kr) | 허가 여부 확인 전 재사용 금지 |
| `school-emblem-dark.png` | `school-emblem.png`의 다크 모드용 변형 | 원본과 동일 | 원본과 동일 |
| `thumbnail.png` | `school-emblem.png` 이용 직접 제작 | 원본과 동일 | 원본과 동일 |


## 관리자 도구

사이트 내비게이션이나 sitemap에는 관리자 링크를 두지 않아요. 설정과 배포를 마친 뒤 서비스의 /admin, /admin.html 또는 /admin/로 직접 접속해 주세요. 페이지에는 noindex와 엄격한 CSP를 적용하지만, 주소를 숨기거나 검색을 막는 것만으로 인증을 대신할 수는 없어요.

### 1. 시크릿 준비

사용자가 개인 터미널에서 아래 명령을 각각 한 번씩 실행해 서로 다른 두 값을 만들어요. 에이전트는 실행하거나 결과를 조회하지 않아요.

```sh
openssl rand -base64 32
openssl rand -base64 32
```

첫 값은 ADMIN_TOKEN, 두 번째 값은 ADMIN_SESSION_SECRET에 사용해요. 화면 공유·터미널 녹화를 끄고, 값을 명령 인자·문서·Git에 붙여 넣지 마세요.

### 2. TOTP 설정

```sh
node scripts/admin-totp-setup.mjs
```

사용자가 직접 실행해요. 발급자 jihs-lostnfound, 계정 admin을 확인하고 인증 앱에 Base32 키를 직접 입력해요. 앱에 표시된 6자리 코드로 연결을 확인해 주세요. QR 라이브러리는 사용하지 않아요. 인증 앱을 두 기기에 등록하고 키는 비밀번호 관리자에 안전하게 백업해 주세요. 스크린샷·클립보드 복사를 피하고 설정 후 터미널 기록과 스크롤백을 지워 주세요. 스크립트는 파일이나 로그를 저장하지 않지만 터미널 앱의 기록 기능은 별개예요.

### 3. 시크릿 등록

각 명령의 대화형 입력으로 Production 시크릿을 등록해요. 프로젝트명 자리표시자는 실제 프로젝트 이름으로 바꿔 주세요.

```sh
npx wrangler pages secret put ADMIN_TOKEN --project-name <프로젝트명>
npx wrangler pages secret put ADMIN_SESSION_SECRET --project-name <프로젝트명>
npx wrangler pages secret put ADMIN_TOTP_SECRET --project-name <프로젝트명>
```

기존 PASSWORD_PEPPER와 TURNSTILE_*는 조회·교체하지 않아요. 관리자 기능의 세 이름만 등록 여부를 확인하고 값은 출력하지 마세요. wrangler.toml의 vars에 시크릿을 넣지 않아요.

### 4. 마이그레이션을 코드 배포보다 먼저 실행

기존 운영 DB에는 관리자 코드를 배포하기 **전에** 아래 마이그레이션을 적용해야 해요. 운영자의 사전 승인, 스키마·행 수 점검, 유효한 백업 또는 Time Travel 복원 지점 확보 후에만 실행해요.

```sh
npx wrangler d1 execute jungil-lost-and-found --remote --file cloudflare/migrations/0001_admin_security.sql
```

이미 적용되었으면 다시 실행하지 않아요. 기존 운영 DB에 신규 설치용 schema.sql을 대신 실행하지 마세요. 신규 DB는 최종 schema.sql을 사용하며 0001을 중복 적용하지 않아요. 롤백 SQL도 별도 승인 후에만 사용해요. 적용 전후 posts와 post_comments 행 수가 같고 hidden 기본값이 0인지 확인해 주세요. 사용자 게시물은 테스트에 쓰지 않아요. Preview가 운영 DB/R2와 공유될 수 있음도 고려해 주세요.

코드 푸시·Production 배포는 별도 승인 후 진행해요. 새 빌드 로그에서 의존성 설치와 Functions 번들 성공을 모두 확인해 주세요. 이 저장소의 준비만으로 운영에 적용된 것은 아니에요.

### 5. 로그인과 API

UI에서 관리자 토큰과 TOTP를 입력하면 /api/admin/login에 Bearer 토큰과 X-Admin-OTP 헤더를 함께 보내요. 성공 후 원본 입력은 지우고, 발급된 세션 토큰만 sessionStorage에 저장해요. 나머지 관리자 API는 이 세션 토큰만 받아요. 새로고침 시 /api/admin/session으로 확인하며, 401·429·만료 시 저장된 세션을 지우고 로그인 화면으로 돌아가요. 로그아웃은 현재 탭의 세션 저장만 지워요.

다음 curl 예시는 자리표시자만 포함해요. 실제 값을 명령 기록·스크린샷·로그에 남기지 말고, 로그인 응답의 세션 토큰도 공개하지 마세요. 같은 TOTP step은 성공 후 재사용할 수 없어요.

```sh
curl -X POST 'https://<서비스주소>/api/admin/login' \
  -H 'Authorization: Bearer <ADMIN_TOKEN>' \
  -H 'X-Admin-OTP: <OTP_CODE>'

curl 'https://<서비스주소>/api/admin/session' \
  -H 'Authorization: Bearer <SESSION_TOKEN>'

curl 'https://<서비스주소>/api/admin/posts?status=all&limit=20' \
  -H 'Authorization: Bearer <SESSION_TOKEN>'
```

| 메서드 | 경로 | 기능 |
| --- | --- | --- |
| POST | /api/admin/login | 토큰 + 6자리 OTP 로그인 |
| GET | /api/admin/session | 세션 및 만료 시각 확인 |
| GET | /api/admin/posts | status, q, limit, cursor 목록 |
| GET | /api/admin/posts/:id | 숨김 포함 상세·댓글 |
| POST | /api/admin/posts/:id/hide, /unhide | 게시물 숨김·복구 |
| DELETE | /api/admin/posts/:id | 7일 보호 삭제, 긴급 시 force=1 |
| POST | /api/admin/comments/:id/hide, /unhide | 댓글 숨김·복구 |
| DELETE | /api/admin/comments/:id | 댓글 삭제, 긴급 시 force=1 |
| GET | /api/admin/uploads/:filename | 세션 인증 사진 조회 |

관리자 목록의 댓글 수는 숨김 포함 전체 수이며 공개 목록은 숨김 댓글을 제외해요. UI에서 숨김 7일 전에는 일반 삭제가 비활성화돼요. 일반 영구 삭제는 항목 이름을 보여 주는 확인을 두 번 거치고, 긴급 삭제는 '삭제'를 직접 입력해야 요청해요. 사진은 인증 fetch로 가져와 Blob URL로 표시하고 사용 후 해제해요.

보안 모델은 토큰 + TOTP의 2요소 로그인, D1의 원자적 TOTP 재사용 방지, HMAC 서명 15분 세션, 숨김 후 7일 보호, 변경 감사 로그와 출처 검사로 구성돼요. 감사에는 토큰·OTP·원문 IP·비밀번호 파생값을 남기지 않아요. 요청 실패 잠금과 일반 요청 제한도 적용돼요.

### 로컬 서버 지원 범위

**로컬 서버는 관리자 도구 미지원**이에요. npm start의 JSON 서버에서는 관리자 페이지와 세 경로의 보안 헤더를 미리 볼 수 있지만 관리자 로그인·조작 API는 제공하지 않아요. posts.json에 관리자 전용 상태를 새로 쓰지 않으며, 환경변수를 설정해도 관리자 API가 활성화되지 않아요.

D1의 원자적 TOTP step 소비, IP/전역 잠금, 감사 트랜잭션을 JSON 저장소에 따로 구현하면 인증 동작이 이중화되고 보안 검증 범위가 커지기 때문이에요. 이를 급하게 단순화하는 대신 Pages Functions API를 유지했어요. 실제 동작은 설정된 Pages 환경에서 확인해 주세요. npm test의 메모리 SQLite API 검증과 로컬 모의 API를 이용한 브라우저 UI 검증은 운영 배포 검증과 구분해요.

## 보안 운영

- 서버에 세션을 저장하지 않아 발급된 세션 토큰을 개별 폐기할 수 없어요. 유출이 의심되면 ADMIN_SESSION_SECRET과 ADMIN_TOKEN을 사용자가 각각 교체하고 재배포해 주세요. 이전 세션은 새 서명 키로 검증되지 않아요. 같은 키로 만든 기존 IP 제한 버킷도 새 키와 연결되지 않아요.
- **TOTP 복구:** 인증 앱 기기를 잃었고 백업도 없으면 Cloudflare 계정에 접근 가능한 운영자가 설정 스크립트를 직접 실행해 새 키를 만든 뒤 ADMIN_TOTP_SECRET을 교체하고 재배포해요. 기존 admin_totp_state는 그대로 두어도 돼요. 직전에 미래 step의 코드를 사용했다면 다음 step까지 잠시 기다려야 할 수 있어요.
- 휴대폰 시간은 자동 설정으로 두고 인증 코드는 누구에게도 공유하지 마세요. 로그인이 실패하면 **다음 코드가 나올 때까지 기다렸다가** 입력해 주세요.
- 학교 공용 IP에서는 다른 사람의 실패 때문에 최대 10분 동안 로그인 잠금이 걸릴 수 있어요. 이때 모바일 데이터로 접속할 수 있어요. 전역 실패 잠금(시간당 30회 초과 시 15분)이나 일반 요청 제한은 IP 변경만으로 해결되지 않을 수 있으니 안내에 따라 기다려 주세요.
- Cloudflare와 GitHub 계정에 2단계 인증을 켜고 관리자 토큰은 운영자 본인만 보관해 주세요. Cloudflare 계정은 키를 다시 등록하는 복구 수단이자 최상위 신뢰 지점이에요.
- Cloudflare Access를 추가하려면 Zero Trust에서 해당 서비스 호스트의 /admin*와 /api/admin/*를 보호하는 애플리케이션·허용 정책을 설정하고, Pages에 ACCESS_TEAM_DOMAIN과 ACCESS_AUD를 **둘 다** 변수로 등록해요. 실제 값은 저장소에 넣지 않아요. API는 Access JWT의 서명·issuer·audience·만료를 검사해요. pages.dev와 Preview 주소에서는 Access 동작이 확인되어야 하며, 경로 보호가 되는지와 다른 호스트로 우회되지 않는지 실제 배포 후 점검해 주세요. [Pages Access 안내](https://developers.cloudflare.com/pages/platform/known-issues/#enable-access-on-your-pagesdev-domain)를 함께 확인해 주세요.
- 공개 사진의 기존 1년 캐시 정책은 유지돼 있어, 이미 저장된 사진은 숨김 후에도 표시될 수 있어요. R2 삭제 실패 시 고아 사진이 남을 수도 있어요. 또한 기존 해결 게시물 정리 Worker는 숨김을 검사하지 않아 관리자 7일 보호와 별도로 정리할 수 있어요. 이 단계에서 서버 API나 캐시·Worker 정책을 변경하지 않았어요.
