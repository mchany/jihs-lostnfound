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

익명 식별 쿠키는 `cookie@1.1.1`로 발급·검증하며, `ANONYMOUS_ID_SECRET` 환경변수가 필요해요. 180일짜리 HttpOnly 쿠키를 발급하고 재전송으로 저장을 확인해요. 공개 글·댓글의 작성자 식별·이용자 차단·비밀번호 입력 제한·신고 중복과 횟수 제한에 검증된 쿠키 ID를 사용해요. 관리자 인증은 별도예요. 설정·API·범위는 [익명 쿠키 문서](docs/anonymous-identity.md)를 확인해 주세요.

## Cloudflare Pages 배포

### 1. Pages 프로젝트 만들기

먼저 해당 저장소를 포크합니다. 그 뒤 Cloudflare 대시보드에서 Workers & Pages → Create application → Pages → Connect to Git을 선택하고 포크한 저장소의 `main` 브랜치를 연결합니다. 빌드 출력 디렉터리는 `public`으로 설정해요. 정적 웹 파일만 이 폴더에 두고 `functions/`, 설정·SQL·서버·운영 문서는 루트에 유지해요. `public/404.html`로 없는 정적 경로가 홈페이지 대신 404가 되게 하며, `public/_routes.json`은 `/api/*`, `/uploads/*`와 이전 관리자 UI 차단 경로에만 Functions를 실행해요. 관리자 기능의 otplib 의존성 설치와 Functions 번들이 빌드 로그에서 성공하는지 확인해 주세요. 설치가 생략되면 운영자가 빌드 명령에 `npm ci`를 설정하는 등의 조치를 해야 해요. 설정을 바꾸기 전에 현재 로그와 프로젝트 설정을 확인해 주세요. 저장소의 `wrangler.toml`은 Pages 설정 파일입니다.

### 2. D1 데이터베이스 만들기

Workers & Pages → D1 SQL Database에서 `jungil-lost-and-found` 데이터베이스를 만듭니다. D1 콘솔에서 [`cloudflare/schema.sql`](cloudflare/schema.sql)을 실행합니다.

### 3. R2 버킷 만들기

R2 Object Storage에서 `jungil-lost-and-found-images` 버킷을 만듭니다. 사진은 R2에 비공개로 저장되고 Pages Function이 `/uploads/...` 경로로 전달하므로 공개 버킷이나 공개 도메인이 필요하지 않습니다.

### 4. Pages Function에 리소스와 secret 연결

Pages 프로젝트의 Settings → Functions → Bindings에서 두 바인딩을 추가합니다.
*wrangler.toml을 직접 수정해야 할 수 있습니다.

- D1 database: 변수 이름 `DB`, 위에서 만든 데이터베이스 선택
- R2 bucket: 변수 이름 `IMAGES`, 위에서 만든 버킷 선택

관리자 도구에는 별도 D1 `jihs-lostnfound-admin`과 `ADMIN_DB` 바인딩이 필요해요. 운영자의 승인 후 생성하고 **Production에만** 연결해요. Preview에는 `ADMIN_DB`와 관리자 시크릿을 등록하지 않아요. 공개 서비스의 기존 `DB`·`IMAGES` 설정은 유지해 주세요.

Settings → Variables and Secrets에서 `PASSWORD_PEPPER`를 Secret으로 추가합니다. 값은 32자 이상의 임의 문자열로 만들고 GitHub에 커밋하거나 공개하지 마세요. 이 키는 게시물과 댓글 비밀번호 해시에 사용됩니다. Production 환경에 리소스와 secret을 연결한 뒤 프로젝트를 다시 배포합니다. 미리 보기 배포에서도 확인하려면 Preview 환경에도 같은 설정을 연결하세요.

이제 Cloudflare가 제공하는 `*.pages.dev` 주소에서 게시물을 등록해 확인합니다. GitHub Pages 주소는 정적 파일만 제공하므로 API는 실행하지 않습니다. Cloudflare 배포 확인 후 Pages 주소를 새 서비스 주소로 바꾸거나, 사용자에게 Cloudflare 주소를 공유하세요.

## 자동 삭제 Worker

`workers/resolved-post-cleanup/`은 Cron Trigger로 정기 실행되는 별도 Worker입니다. '주인을 찾았어요'로 처리된 게시물 중 한 달이 지난 것을 찾아 D1에서 삭제하고, 연결된 R2 사진도 함께 지웁니다.

- **대상**: `resolved = 1`, `hidden = 0`이고 resolved_at이 한 달 전 이하인 게시물(달력 기준). 숨김 글은 기간과 관계없이 제외하고 관리자 도구에서만 영구 삭제해요. 복구하면 기존 resolved_at 기준으로 다음 정리 대상이 될 수 있어요.
- **충돌 방지**: 후보 선택과 실제 삭제 배치에서 모두 공개 상태를 검사해요. 선택 후 숨겨진 글의 본문·댓글은 삭제하지 않고, 사진 정리 큐도 게시물 행이 없을 때만 처리해요. 숨김 컬럼이 없는 DB에서는 정리를 중단해요.
- **삭제 범위**: D1 게시물 행, 댓글(`ON DELETE CASCADE`), R2 사진
- **바인딩**: Pages 프로젝트와 같은 D1(`DB`)과 R2(`IMAGES`) 사용

Pages Functions는 Cron Trigger를 지원하지 않아서 Worker를 따로 두었습니다.

## 코드 구성

- `public/staff728419.html`, `public/js/admin.js`, `public/css/admin.css`: 관리자 UI
- `public/_headers`: `/staff728419*`의 CSP·보안 헤더
- `public/_routes.json`, `public/404.html`: Functions 실행 범위와 없는 정적 경로의 404
- `functions/_shared/admin.js`: TOTP·세션·Access·제한·감사 헬퍼
- `functions/_shared/admin-accounts.js`, `functions/_shared/admin-password.js`: 토큰 등록·관리자별 ID 로그인·비밀번호 검증
- `functions/_shared/admin-moderation.js`, `functions/api/admin/`: 관리자 API와 사진 조회
- `functions/_shared/admin-audit.js`, `public/js/admin-log-format.js`: 활동 로그 조회·로그아웃 세션 차단·초 단위 표시
- `functions/admin.js`, `functions/admin.html.js`, `functions/admin/`, `functions/_shared/retired-admin.js`: 이전 관리자 페이지의 캐시 없는 404 응답
- `functions/_shared/photos.js`: 사진 삭제 공용 헬퍼
- `scripts/admin-totp-setup.mjs`: 사용자가 직접 실행하는 TOTP 설정 도구
- `scripts/admin-credentials-setup.mjs`, `scripts/lib/admin-credential-policy.mjs`: 기존 관리자를 유지하며 추가 관리자별 토큰·TOTP를 로컬에서 준비하는 도구
- `cloudflare/migrations/`, `cloudflare/rollbacks/`: 승인 후 적용할 마이그레이션·롤백
- `cloudflare/admin/schema.sql`, `cloudflare/admin/migrations/`, `cloudflare/admin/rollbacks/`: 별도 관리자 DB의 스키마·마이그레이션·롤백
- `tests/`: 로컬 SQLite API 회귀·보안 검증
- `docs/admin-stage1.md`, `docs/admin-stage2.md`, `docs/admin-stage3.md`: 단계별 작업·검증 기록
- `docs/admin-stage4.md`: 관리자 저장소 분리, 원격 적용 결과와 남은 검증
- `docs/admin-stage5.md`: 로컬 검증 예외, Preview 읽기 전용 검증과 수정된 릴리스 게이트
- `docs/admin-path-cron.md`: 관리자 주소 변경과 숨김 게시물의 Cron 보호·배포 절차
- `docs/admin-credential-preparation.md`: 추가 관리자 자격 증명 준비와 기존 관리자 보존
- `docs/admin-accounts.md`: 관리자 등록·ID 로그인·감사 식별과 마이그레이션 절차
- `docs/admin-activity-logs.md`: 수정·삭제 불가 활동 로그, 제목/내용 보관과 적용 절차
- `public/`: 공개 HTML·CSS·이미지·폰트와 브라우저 JS (기존 공개 URL 유지)
- `public/js/`: 브라우저 UI와 API 호출 모듈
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
| `ADMIN_DB` | D1 바인딩, Production 전용 | TOTP 재사용 상태·감사 로그·관리자 요청 제한 저장 |
| `IMAGES` | R2 바인딩 | 사진 저장 |
| `PASSWORD_PEPPER` | 시크릿 | 비밀번호 해시 |
| `TURNSTILE_SECRET_KEY` | 시크릿 | 게시 시 봇 검증 |
| `TURNSTILE_SITE_KEY` | 시크릿 | Turnstile 위젯 표시 |
| `ADMIN_TOKEN` | 시크릿 | 기존 관리자 최초 등록·등록 전 호환 로그인용 토큰, 최소 32자 |
| `ADMIN_SESSION_SECRET` | 시크릿 | 15분 세션 서명용 키, 최소 32자 |
| `ADMIN_TOTP_SECRET` | 시크릿 | 2요소 로그인용 TOTP Base32 키, 디코딩 후 최소 20바이트 |
| `ADMIN_PASSWORD_PEPPER` | 시크릿 | 관리자 계정 비밀번호 검증용 독립 키, 최소 32자. 등록·ID 로그인에 필요 |
| `ADMIN_TOKEN_<발급 ID 대문자>` | 추가 관리자 시크릿 | 개인별 최초 등록 토큰. 등록 완료 후 추가 관리자 토큰만 제거할 수 있음 |
| `ADMIN_TOTP_SECRET_<발급 ID 대문자>` | 추가 관리자 시크릿 | 개인별 인증 앱 키. 등록 후에도 유지 |
| `ACCESS_TEAM_DOMAIN` | 선택 변수 | Cloudflare Access 팀 호스트 이름(스킴·경로 제외) |
| `ACCESS_AUD` | 선택 변수 | Cloudflare Access 애플리케이션의 AUD |

세 관리자 시크릿은 모두 서로 달라야 해요. `ADMIN_DB`가 없거나 시크릿의 존재·형식·길이·중복 조건을 만족하지 않으면 관리자 API가 503으로 비활성화돼요. `ACCESS_*`는 둘 다 없으면 검증을 건너뛰고, 하나만 설정하면 503을 반환해요. 실제 값은 코드·문서·로그에 넣지 않아요.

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

사이트 내비게이션이나 sitemap에는 관리자 링크를 두지 않아요. 설정과 배포를 마친 뒤 서비스의 `/staff728419`로 직접 접속해 주세요(`/staff728419.html`, `/staff728419/`도 같은 페이지예요). 이전 `/admin`, `/admin.html`, `/admin/`는 404이며 새 주소로 리다이렉트하지 않아요. 페이지에는 noindex와 엄격한 CSP를 적용하지만, 주소 변경은 2요소 인증을 대신하지 않아요. API 주소 `/api/admin/*`는 유지돼요.

### 기존 관리자를 유지하며 계정 등록하기

기본 로그인 창은 ID·비밀번호·OTP를 받아요. 처음에는 아래의 **새로 등록**을 눌러 발급 토큰·OTP를 확인하고, 5분 안에 원하는 ID와 비밀번호를 정해요. 등록 완료 시 15분 세션으로 로그인되고 이후에는 ID·비밀번호·OTP를 사용해요. 토큰은 한 번만 계정 등록에 사용할 수 있어요.

기존 관리자도 **현재 ADMIN_TOKEN과 현재 인증 앱**으로 같은 절차를 진행해요. 기존 세 시크릿과 앱 키, OTP 재사용 기록을 교체·초기화하지 않아요. 등록 전에는 기존 토큰 로그인 API가 유지되고, 등록한 뒤에는 같은 토큰으로 일반 로그인하거나 두 번째 계정을 만들 수 없어요. 이미 발급된 세션은 남은 15분 범위에서 이어받아요. 작업 감사의 actor_id에는 설정한 로그인 ID가 기록돼요.

ID는 소문자 영문으로 시작하는 영문·숫자 3~32자, 비밀번호는 제어 문자 없이 12~128자로 정해요. unknown·unregistered는 시스템용이며 admin은 기존 관리자에게 예약돼 있어요. [전체 등록·운영 절차](docs/admin-accounts.md)를 먼저 확인해 주세요.

### 추가 관리자 자격 증명 준비

**이미 운영 중인 관리자의 ADMIN_TOKEN·ADMIN_TOTP_SECRET·ADMIN_SESSION_SECRET을 바꾸지 마세요.** 아래 1~3의 기존 관리자 발급 절차는 최초 설치용이에요. 추가 관리자마다 프로젝트 폴더의 개인 터미널에서 다음 도구를 직접 실행해요. 에이전트는 실행하지 않아요.

```sh
node scripts/admin-credentials-setup.mjs
```

사용 중인 ID와 겹치지 않는 소문자 영문·숫자 3~32자 ID를 정해 두 번 확인해요. 기존 `admin`은 예약돼 있어요. 도구는 개인 토큰과 TOTP 키, 각 보관명 `ADMIN_TOKEN_<대문자 ID>`·`ADMIN_TOTP_SECRET_<대문자 ID>`를 표시해요. 인증 앱의 발급자는 jihs-lostnfound, 계정명은 새 ID로 등록하고 6자리 코드로 연결을 확인해요. 같은 관리자 본인의 두 기기에 등록하고 ID·토큰·키는 비밀번호 관리자에 보관한 뒤 터미널 기록을 지워 주세요. 실제 값은 Git·문서·채팅에 넣지 않아요.

도구는 파일을 저장하거나 Cloudflare에 자동 등록하지 않고 기존 시크릿·DB도 조회하지 않아요. 운영자가 표시된 개인별 이름을 Production의 암호화된 Secret으로 추가하고 배포한 뒤 새 관리자가 **새로 등록**에서 ID·비밀번호를 정해요. 발급 ID는 설정 이름을 구분하는 값이고, 로그인 ID는 화면에서 별도로 선택할 수 있어요. 대시보드의 기존 세 항목을 덮어쓰지 마세요. 자세한 절차는 [추가 관리자 자격 증명 준비](docs/admin-credential-preparation.md)를 확인해 주세요.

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

관리자 계정 등록·ID 로그인에는 별도 `ADMIN_PASSWORD_PEPPER`도 필요해요. 운영자가 개인 터미널에서 `openssl rand -base64 32`를 별도로 한 번 실행해 만들고, Pages → Settings → Variables and Secrets에서 **Production의 암호화된 Secret**으로 추가해요. 기존·개인별 토큰/TOTP/세션 키와 모두 다르게 정하고 Preview에는 등록하지 않아요. 에이전트는 생성·조회·설정하지 않아요. 이 키를 교체하면 기존 비밀번호를 다시 설정해야 하므로 안전하게 백업하고 세션 키와 함께 무심코 교체하지 마세요.

### 4. 마이그레이션을 코드 배포보다 먼저 실행

관리자 코드를 배포하기 **전에** 두 DB의 마이그레이션을 각각 적용해야 해요. 아래 명령은 실행 절차이며 자동 적용하지 않아요. 각 원격 쓰기 전에 SQL 전문·롤백을 검토하고 운영자의 별도 승인을 받아요. 기존 DB의 스키마·행 수를 점검하고 유효한 백업 또는 Time Travel 복원 지점을 확보해 주세요.

먼저 승인 후 새 D1 `jihs-lostnfound-admin`을 생성하고 실제 ID를 `wrangler.toml`의 Production `ADMIN_DB`에 연결해요. 생성 전에는 ID 자리표시자를 넣지 않아요. 관리자 DB의 번호는 게시물 DB와 독립적으로 시작해요.

```sh
npx wrangler d1 execute ADMIN_DB --env production --remote --file cloudflare/admin/migrations/0001_admin_storage.sql
```

그다음 기존 게시물 DB에 숨김 컬럼이 아직 없을 때만 아래 파일을 적용해요.

```sh
npx wrangler d1 execute DB --env production --remote --file cloudflare/migrations/0001_admin_security.sql
```

이미 적용되었으면 다시 실행하지 않아요. 기존 운영 DB에 신규 설치용 schema.sql을 대신 실행하지 마세요. 신규 설치 시 게시물 DB에는 `cloudflare/schema.sql`, 관리자 DB에는 `cloudflare/admin/schema.sql`을 사용하고 같은 DB에 0001을 중복 적용하지 않아요. 롤백 파일은 각각 `cloudflare/rollbacks/0001_admin_security.sql`, `cloudflare/admin/rollbacks/0001_admin_storage.sql`이며 별도 승인 후에만 사용해요. 게시물 롤백은 공용 `rate_limits`를 보존해요.

계정 등록 기능을 기존 ADMIN_DB에 추가할 때는 `cloudflare/admin/migrations/0002_admin_accounts.sql`도 **코드 배포보다 먼저**, SQL 전문·롤백 검토와 승인 후 한 번 적용해요. 기존 OTP singleton·감사·제한 행은 유지하고 계정·등록 권한·추가 관리자 OTP 상태 테이블 및 감사 식별 컬럼만 추가해요. 기존 DB에 최신 schema.sql을 재실행하는 것으로 마이그레이션을 대신하지 마세요. 이 프로젝트의 운영 ADMIN_DB에는 2026-10-25 사용자 승인 후 0002를 적용했으므로 **다시 실행하지 않아요.** 계정 코드의 Production 반영은 별도 PR 머지·배포 단계예요. 자세한 적용 순서는 `docs/admin-accounts.md`에 있어요.

신규 설치의 0001 적용 직후에는 관리자 DB의 세 테이블과 `admin_totp_state` 초기 행 `(1, 0)`을 확인해요. 0002 적용 후에는 관리자 테이블이 여섯 개예요. 기존 설치의 OTP step은 초기화하지 않고, 기존 감사·제한 행과 공개 DB의 게시물·댓글 행 수도 유지해야 해요. 기존 공개 DB에 관리자 테이블이 남아 있는 설치라면 이 절차를 그대로 실행하지 말고 데이터 이관을 먼저 검토해 주세요.

Pages 환경별 설정은 [공식 문서](https://developers.cloudflare.com/pages/functions/wrangler-configuration/#production-and-preview-deployments)를 따라요. Production의 D1 목록을 재정의할 때 `DB`와 `ADMIN_DB`를 함께 적고, 다른 비상속 설정인 `IMAGES` 등도 빠짐없이 유지해요. 최상위·Preview에는 `ADMIN_DB`를 넣지 않으며 관리자 시크릿은 파일에 쓰지 않아요. 2026-10-25 사용자 승인으로 새 DB를 생성하고 실제 ID를 루트 설정의 Production 바인딩에 반영했으며, 두 원격 마이그레이션도 적용했어요. **해당 운영 DB에 위 0001 파일을 다시 적용하지 마세요.** Wrangler CLI에 로그인 정보가 없어 연결된 Cloudflare 확장의 원격 D1 API로 파일 전문을 실행했어요. 마이그레이션 이력 테이블을 별도로 만들지 않았으므로 향후 `migrations apply` 사용 전 실제 스키마와 적용 기록을 먼저 대조해요. 코드 푸시·배포는 아직 하지 않았어요. 사용자 게시물은 테스트에 쓰지 않아요. Preview가 운영 DB/R2와 공유될 수 있음도 고려해 주세요.

코드 푸시·Production 배포는 별도 승인 후 진행해요. 새 빌드 로그에서 의존성 설치와 Functions 번들 성공을 모두 확인해 주세요. 이 저장소의 준비만으로 운영에 적용된 것은 아니에요.

### 5. 로그인과 API

UI는 등록 시 토큰+OTP 확인 → 메모리에만 두는 5분 등록 권한 → ID·비밀번호 설정 순서예요. 이후 /api/admin/login에는 JSON의 id·password와 X-Admin-OTP를 보내요. 원본 입력은 제출 즉시 지우고, 최종 15분 세션 토큰만 sessionStorage에 저장해요. 나머지 관리자 API는 이 세션 토큰만 받아요. 새로고침 시 /api/admin/session으로 계정 상태·만료를 확인하며, 401·429·만료 시 저장된 세션을 지우고 로그인 화면으로 돌아가요. 로그아웃 버튼은 서버에 기록과 해당 세션 차단을 요청한 뒤 현재 탭의 세션을 지워요. 네트워크 오류 때도 로컬 세션은 지우고 서버 처리 여부를 확인하지 못했다는 안내를 보여줘요.

다음 curl 예시는 등록 전 기존 관리자 호환 API의 자리표시자예요. 계정 등록 후에는 기본 UI에서 ID·비밀번호·OTP로 로그인해요. 실제 값을 명령 기록·스크린샷·로그에 남기지 말고 세션 토큰도 공개하지 마세요. 같은 TOTP step은 성공 후 재사용할 수 없어요.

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
| POST | /api/admin/register/start | 발급 토큰 + OTP 확인, 5분 단일 계정 등록 권한 |
| POST | /api/admin/register/complete | 등록 권한 + 직접 정한 id·password로 계정 생성·세션 발급 |
| POST | /api/admin/login | JSON id·password + 6자리 OTP 로그인. 등록 전 기존 관리자만 토큰 방식 호환 |
| GET | /api/admin/session | 세션 및 만료 시각 확인 |
| POST | /api/admin/logout | 로그아웃 기록과 현재 세션 차단 |
| GET | /api/admin/logs | 수정·삭제 불가 활동 로그, category·limit·cursor 조회 |
| GET | /api/admin/posts | status, q, limit, cursor 목록 |
| GET | /api/admin/posts/:id | 숨김 포함 상세·댓글 |
| POST | /api/admin/posts/:id/hide, /unhide | 게시물 숨김·복구 |
| DELETE | /api/admin/posts/:id | 7일 보호 삭제, 긴급 시 force=1 |
| POST | /api/admin/comments/:id/hide, /unhide | 댓글 숨김·복구 |
| DELETE | /api/admin/comments/:id | 댓글 삭제, 긴급 시 force=1 |
| GET | /api/admin/uploads/:filename | 세션 인증 사진 조회 |

관리자 목록의 댓글 수는 숨김 포함 전체 수이며 공개 목록은 숨김 댓글을 제외해요. UI에서 숨김 7일 전에는 일반 삭제가 비활성화돼요. 일반 영구 삭제는 항목 이름을 보여 주는 확인을 두 번 거치고, 긴급 삭제는 '삭제'를 직접 입력해야 요청해요. 사진은 인증 fetch로 가져와 Blob URL로 표시하고 사용 후 해제해요.

보안 모델은 최초 토큰+TOTP 등록, 이후 비밀번호+TOTP 로그인, D1의 관리자별 원자적 TOTP 재사용 방지, HMAC 서명 15분 세션, 숨김 후 7일 보호, ID가 붙는 감사 로그와 출처 검사로 구성돼요. 감사에는 토큰·OTP·원문 IP·비밀번호 파생값을 남기지 않아요. 요청 실패 잠금과 일반 요청 제한도 적용돼요. 등록된 계정은 요청마다 활성 상태와 인증 버전을 확인하므로 계정 단위 세션 차단이 가능해요.

인증·TOTP step·감사·관리자 제한은 `ADMIN_DB`에, 게시물·댓글·숨김 상태는 `DB`에 저장해요. 두 DB를 묶는 트랜잭션은 없어요. 숨김·복구·삭제는 제목/댓글 내용이 담긴 `pending` 감사를 먼저 기록하고, 이 기록이 실패하면 변경하지 않아요. 콘텐츠 DB 변경 후 `ok` 또는 `failed`로 한 번 완료하며, 성공 시 별도 활동 로그가 같은 ADMIN_DB 트랜잭션에서 추가돼요. 마지막 기록이 실패하면 이미 완료된 변경은 유지되고 `pending`이 남으며, 활동 로그 화면에 완료 확인이 필요한 작업 수를 표시해요. R2 삭제 실패도 기존처럼 성공 응답과 안전한 오류 로그를 남겨요.

### 활동 로그

자동 세션 만료도 `관리자 <ID>가 로그아웃했습니다. (세션 만료)`로 표시해요. 서버가 보관한 발급 정보로 다음 활동 로그 조회 때 한 번만 기록하며 표시 시각은 실제 만료 시각이에요. 브라우저를 닫아도 대상이며 직접 로그아웃한 세션은 제외해요. **운영 ADMIN_DB에는 `cloudflare/admin/migrations/0004_admin_session_expiry.sql`을 2026-10-26 승인 후 적용 완료했으니 재실행하지 마세요.** 다른 DB에는 코드 배포 전에 적용해야 해요. 추가 환경변수는 없으며 기존 시크릿을 유지해요. 적용·롤백·기존 세션 범위는 [활동 로그 문서](docs/admin-activity-logs.md#세션-만료)를 확인해 주세요.

관리자 화면의 **활동 로그** 탭에서 숨김·복구·삭제와 성공한 로그인·로그아웃을 확인해요. 한국 시간으로 초까지 표시하며 관리자 ID·게시물 제목 또는 댓글 내용·UUID를 함께 보여줘요. 삭제 전 텍스트를 보관하므로 삭제 후에도 조회할 수 있어요. 과거 기록에 텍스트가 없으면 기록 없음으로 표시해요. 필터·새로고침·더 보기를 제공하고 수정·삭제 버튼과 API는 없어요. DB 트리거도 활동 로그와 원본 감사의 수정·삭제·덮어쓰기를 차단하며, 원본 감사의 pending 상태만 서버가 ok/failed로 한 번 완료할 수 있어요.

**코드 배포 전에 ADMIN_DB에 `cloudflare/admin/migrations/0003_admin_activity_logs.sql`을 승인 후 한 번 적용해야 해요.** 이 프로젝트의 운영 ADMIN_DB에는 2026-10-25 사용자 승인 후 적용했으므로 **0003·기존 0001·0002를 다시 실행하지 않아요.** 새 시크릿·바인딩은 필요 없고 기존 관리자 설정을 유지해요. SQL 전문·롤백·검증·보안 경계는 `docs/admin-activity-logs.md`를 확인해 주세요.

### 로컬 서버 지원 범위

**로컬 서버는 관리자 도구 미지원**이에요. npm start의 JSON 서버에서는 관리자 페이지와 세 경로의 보안 헤더를 미리 볼 수 있지만 관리자 로그인·조작 API는 제공하지 않아요. posts.json에 관리자 전용 상태를 새로 쓰지 않으며, 환경변수를 설정해도 관리자 API가 활성화되지 않아요.

D1의 원자적 TOTP step 소비, IP/전역 잠금, 감사 저장을 JSON 저장소에 따로 구현하면 인증 동작이 이중화되고 보안 검증 범위가 커지기 때문이에요. Pages Functions API를 유지했어요. `wrangler pages dev` 검증에는 원격 리소스 대신 별도 로컬 `DB`·`ADMIN_DB`와 R2를 사용해요. 4단계의 Windows 환경에서는 Wrangler 런타임이 시작되지 않아 `--local` 마이그레이션과 Pages 실제 실행은 확인하지 못했어요. `npm test`의 분리된 SQLite API 검증은 통과했으며 운영 배포 검증과 구분해요. 재현 명령과 미완료 항목은 `docs/admin-stage4.md`에 있어요.

## 보안 운영

### 공개 글·댓글 비밀번호 반복 입력 제한

글 비밀번호 확인·수정·삭제·찾음 상태 변경과 댓글 수정·삭제에 익명 쿠키 기반 제한을 적용해요. 같은 쿠키·같은 대상은 10분에 10회, 같은 쿠키 전체는 분당 60회까지이며 초과하면 `429`와 `Retry-After`를 반환해요. 같은 쿠키의 10분간 60회 초과 검사나 한 대상의 20회 실패 누적 뒤에는 추가 Turnstile 인증을 요구해요. 공용 IP의 서로 다른 쿠키는 독립적으로 집계하고 같은 쿠키는 IP가 바뀌어도 제한을 유지해요. 기존 4~32자 비밀번호 정책은 유지해요.

익명 쿠키용 `ANONYMOUS_ID_SECRET`과 기존 `PASSWORD_PEPPER`·Turnstile 설정이 필요하며 콘텐츠 DB의 `rate_limits`를 그대로 사용해요. 비밀번호 경로는 구 IP/HMAC 버킷을 사용하지 않고 만료 행만 제한적으로 정리해요. 유효한 쿠키가 없으면 검증·변경 전에 428로 중단하고 화면에서 쿠키 준비 후 최대 한 번 재시도해요. 원본 쿠키·IP·비밀번호는 제한 기록에 저장하지 않아요. 동시 요청, 저장 실패 시 503, 로컬 서버와 전환 범위는 [반복 입력 제한 문서](docs/password-attempt-limits.md)를 확인해 주세요.

### 게시물·댓글 신고

게시판 수정·삭제 옆과 상세 페이지·댓글에 빨간색 신고 버튼을 제공해요. 경고 확인 후 별도 입력 없이 신고하며, 같은 대상의 미검토 신고가 3회 누적되면 자동으로 숨겨요. 검증된 익명 쿠키별로 각 게시물·댓글을 한 번만 신고할 수 있고, 중복 시 `이미 신고한 게시글입니다.`를 표시해요. 쿠키별 전체 신고 요청은 첫 요청부터 1시간에 20회까지이며 중복 신고는 할당량을 사용하지 않아요. 같은 IP의 다른 쿠키는 독립적이고 같은 쿠키는 IP 변경·갱신 후에도 제한을 유지해요. 쿠키 삭제·다른 브라우저로 새 ID를 발급받는 경우까지 막는 기기 인증은 아니에요. 관리자 **신고 검토** 탭에서 신고 반려·숨김 복구·영구 삭제를 처리할 수 있어요. 반려·복구 시 신고 횟수를 초기화하고 중복 신고 방지 기록은 유지해요.

운영 콘텐츠 DB의 `cloudflare/migrations/0002_content_reports.sql`은 2026-10-26 적용을 완료했어요. **운영에서는 재실행하지 마세요.** 쿠키 전환은 기존 테이블과 익명 쿠키용 `ANONYMOUS_ID_SECRET`을 사용하며 추가 SQL 마이그레이션은 필요 없어요. 구 HMAC 신고 기록·횟수는 보존하고 새 쿠키 기준은 배포 후 적용해요. 유효한 쿠키가 없으면 428로 중단하고 화면에서 쿠키 준비 후 최대 한 번 재시도해요. 정책·API·마이그레이션·검증 기록은 [신고 시스템 문서](docs/content-reports.md)를 확인해 주세요.

### 익명 쿠키 기반 이용자 차단

관리자 게시물 목록·상세·댓글·신고 검토의 작성자 옆에서 1~36,500일의 정수 일수 또는 영구 차단을 선택하고 차단 사유(필수, 최대 500자)를 입력해요. 사유는 차단 목록과 불변 활동 로그에 남으며 이전 차단의 사유도 보존해요. 작성 시 저장한 쿠키 ID의 SHA-256 해시로 차단하며 같은 IP의 다른 쿠키에는 영향을 주지 않아요. 같은 쿠키는 IP 변경·갱신 후에도 차단되고, 쿠키 삭제·다른 브라우저로 새 ID를 받으면 기존 차단과 연결할 수 없어요. 차단된 쿠키는 정적 파일·공개 API·관리자까지 403으로 거절하며 모든 경로에 no-store를 적용해요. 과거 작성자를 추정해 연결하지 않으므로 쿠키 작성자 정보가 없는 기존 글은 차단할 수 없어요.

관리자 **차단된 유저** 탭에서 현재 유효한 차단을 조회하고 확인 후 해제할 수 있어요. 원문이 삭제된 이용자도 표시하며 차단 관리자·기간·만료·사유를 확인할 수 있어요. 해제와 감사 기록은 함께 커밋하고, 오래된 차단 ID로 재차단된 이용자를 해제하지 못하게 해요. 해제 후 같은 쿠키의 사이트 접근을 허용하되 콘텐츠 숨김·신고·요청 제한은 유지해요. 이 기능에 추가 DB 마이그레이션이나 시크릿은 필요 없어요.

차단된 이용자의 페이지 접속에는 단순 403 문구 대신 차단 기간(일수/영구)·한국 시간 기준 해제 예정·사유를 안내해요. 별도 이미지·CSS·JavaScript 없이 표시되며, 해당 쿠키의 API 요청도 `USER_BLOCKED` 오류로 같은 정보를 전달해요. 과거 미기록 사유는 별도로 안내하고, 만료·관리자 해제 후에는 다시 접근할 수 있어요. 추가 DB 마이그레이션은 필요 없어요.

새 글·댓글은 작성 전 쿠키 발급과 저장을 확인해요. **운영 콘텐츠 DB에는 2026-10-26에 0003·0004 적용을 완료했으니 재실행하지 마세요.** 다른 기존 DB에 0003 차단 스키마가 없다면 `0003_user_blocks.sql` 다음 `0004_cookie_user_blocks.sql`을, 이미 있다면 0004만 한 번 적용해요. 구 HMAC 차단과 감사는 보존하지만 새 쿠키에 승계하지 않아요. 기존 `ANONYMOUS_ID_SECRET`을 사용하며 코드 배포와 설정 변경은 실행하지 않았어요. [전환·배포·검증 문서](docs/user-blocks.md)를 확인해 주세요.

**운영 콘텐츠 DB에는 2026-10-27에 `0005_custom_block_periods.sql` 적용을 완료했으니 재실행하지 마세요.** 기존 차단·감사·콘텐츠를 보존했으며, 과거 사유는 기록 없음으로 표시해요. 코드 배포·머지는 진행하지 않았어요.

새 빈 DB용 `cloudflare/schema.sql`은 쿠키 구조를 바로 생성하며 구 HMAC 구조를 거치는 중복 초기화 SQL을 제거했어요. 기존 DB의 마이그레이션 이력과 사용 중인 쿠키 서명·관리자 HMAC·만료 버킷 정리는 유지해요. 이 정리로 추가 운영 마이그레이션은 필요 없어요.

- 로그아웃하면 서명 토큰 원문 대신 무작위 세션 식별자와 만료 시각을 서버에 기록해 그 세션을 차단해요. 다른 세션을 관리하는 UI는 없어요. 등록 계정의 enabled·auth_version으로 계정 전체를 차단할 수 있지만 원격 변경에는 별도 절차·승인이 필요해요. 전체 세션 유출이 의심되면 ADMIN_SESSION_SECRET과 ADMIN_TOKEN을 사용자가 각각 교체하고 재배포해 주세요. 이전 세션은 새 서명 키로 검증되지 않아요. 같은 키로 만든 기존 IP 제한 버킷도 새 키와 연결되지 않아요. ADMIN_PASSWORD_PEPPER는 이 절차에서 함께 교체하지 않아요.
- **TOTP 복구:** 인증 앱 기기를 잃었고 백업도 없으면 Cloudflare 계정에 접근 가능한 운영자가 설정 스크립트를 직접 실행해 새 키를 만든 뒤 해당 관리자의 TOTP Secret을 교체하고 재배포해요. 기존 관리자는 ADMIN_TOTP_SECRET, 추가 관리자는 발급 ID에 해당하는 접미사 이름을 사용해요. 기존 OTP 상태는 초기화하지 않아요. 직전에 미래 step의 코드를 사용했다면 다음 step까지 잠시 기다려야 할 수 있어요. 비밀번호 분실·pepper 교체에는 별도 비밀번호 복구 절차가 필요하며 자동 재설정 UI는 없어요.
- 휴대폰 시간은 자동 설정으로 두고 인증 코드는 누구에게도 공유하지 마세요. 로그인이 실패하면 **다음 코드가 나올 때까지 기다렸다가** 입력해 주세요.
- 학교 공용 IP에서는 다른 사람의 실패 때문에 최대 10분 동안 로그인 잠금이 걸릴 수 있어요. 이때 모바일 데이터로 접속할 수 있어요. 전역 실패 잠금(시간당 30회 초과 시 15분)이나 일반 요청 제한은 IP 변경만으로 해결되지 않을 수 있으니 안내에 따라 기다려 주세요.
- Cloudflare와 GitHub 계정에 2단계 인증을 켜고 관리자 토큰은 운영자 본인만 보관해 주세요. Cloudflare 계정은 키를 다시 등록하는 복구 수단이자 최상위 신뢰 지점이에요.
- Cloudflare Access를 추가하려면 Zero Trust에서 해당 서비스 호스트의 `/staff728419*`와 `/api/admin/*`를 보호하는 애플리케이션·허용 정책을 설정하고, Pages에 ACCESS_TEAM_DOMAIN과 ACCESS_AUD를 **둘 다** 변수로 등록해요. 기존 `/admin*` 정책을 사용했다면 페이지 보호 경로도 새 주소로 바꿔야 해요. 실제 값은 저장소에 넣지 않아요. API는 Access JWT의 서명·issuer·audience·만료를 검사해요. pages.dev와 Preview 주소에서는 Access 동작이 확인되어야 하며, 경로 보호가 되는지와 다른 호스트로 우회되지 않는지 실제 배포 후 점검해 주세요. [Pages Access 안내](https://developers.cloudflare.com/pages/platform/known-issues/#enable-access-on-your-pagesdev-domain)를 함께 확인해 주세요.
- 공개 사진의 기존 1년 캐시 정책은 유지돼 있어, 이미 저장된 사진은 숨김 후에도 표시될 수 있어요. R2 삭제 실패 시 고아 사진이 남을 수도 있어요. 해결 게시물 정리 Worker에는 앞선 별도 작업으로 hidden 검사가 반영돼 있어 숨김 항목을 건너뛰어요. 이번 계정 기능에서는 공개 API·사진 캐시·Worker를 변경하지 않았어요.
