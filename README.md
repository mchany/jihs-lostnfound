<p align="center">
  <img src="public/school-emblem-dark.png" width="100" />
<p/>

# <p align="center">중일분실물찾기<p/>
<p align="center">중일고등학교 교내 분실물 및 습득물 찾기 게시판<br>© 2026 mchany. All rights reserved.<p/>

<p align="center"><img alt="Static Badge" src="https://img.shields.io/badge/jungil--losts.info-badge?style=for-the-badge&logo=cloudflare&logoColor=f38020&label=live%20page&color=f38020&link=https%3A%2F%2Fjungil-losts.info"><p/>

## 물건을 잃어버린 경우

1. **습득물** 탭에서 물품명이나 장소로 검색합니다.
2. 잃어버린 물건으로 보이는 게시물을 열어 **보관 장소**를 확인합니다. 추가로 확인할 내용이 있으면 댓글을 남깁니다.
3. 해당 게시물이 없으면 **게시물 올리기 → 분실물**을 선택하고, 잃어버린 날짜와 장소, 물건의 특징을 적습니다.

## 물건을 주운 경우

1. **분실물** 탭에서 주인이 올린 게시물이 있는지 확인합니다.
2. 해당 게시물이 있으면 댓글로 발견 장소나 보관 장소를 알립니다.
3. 해당 게시물이 없으면 **게시물 올리기 → 습득물**을 선택하고, 발견한 날짜와 장소, 현재 보관 장소를 적습니다.

## 게시물과 댓글 작성

- 회원가입 없이 닉네임과 비밀번호를 정해 게시물과 댓글을 올릴 수 있습니다. 등록하려면 화면의 자동 등록 방지 인증을 완료해야 합니다.
- 게시물에는 최대 5MB의 사진을 첨부할 수 있습니다. 사진을 올리기 전에 이름표나 학생증에 표시된 이름·학번, 연락처 등 개인정보를 가립니다.
- 게시물을 수정·삭제하거나 찾음 상태를 바꿀 때는 작성 당시의 비밀번호가 필요합니다. 댓글을 수정하거나 삭제할 때는 작성 당시의 닉네임과 비밀번호가 필요합니다.

## 찾음 처리와 신고

- 물건이 주인에게 돌아갔다면 게시물에서 **주인을 찾았어요**를 누르고 작성 당시의 비밀번호를 입력합니다. 잘못 처리했다면 **찾음 취소**로 되돌릴 수 있습니다. 찾음 처리된 공개 게시물은 한 달이 지나면 자동으로 정리됩니다.
- 게시물이나 댓글을 신고하려면 해당 항목의 **신고**를 누르고 확인합니다. 게시물은 게시판과 상세 페이지에서, 댓글은 상세 페이지에서 신고할 수 있습니다.

## 개발·운영

로컬에서는 Node.js 서버가 게시물과 사진을 파일에 저장합니다. 운영에서는 Cloudflare Pages가 화면을 제공하고, Pages Functions가 API 요청을 처리합니다. 게시물과 댓글은 D1에, 사진은 R2에 저장하며, 찾음 처리된 게시물은 별도 Worker가 정리합니다.

### 로컬 실행과 테스트

1. Node.js 20.19 이상에서 `npm ci`로 의존성을 설치합니다. SQLite 테스트에는 Node.js 24를 권장합니다.
2. [익명 쿠키 설정](docs/anonymous-identity.md)에 따라 `ANONYMOUS_ID_SECRET`을 설정합니다. 게시물과 댓글 등록까지 확인하려면 `TURNSTILE_SITE_KEY`와 `TURNSTILE_SECRET_KEY`도 설정합니다.
3. `npm start`를 실행하고 `http://localhost:3000`을 엽니다. 로컬 게시물과 사진은 각각 `data/posts.json`과 `uploads/`에 저장됩니다.
4. `npm test`로 API·SQLite 회귀 테스트를 실행합니다. 관리자 로그인과 조작 API를 직접 확인할 때는 `wrangler pages dev`와 별도의 로컬 `DB`·`ADMIN_DB`·R2를 사용합니다. 검증 범위와 재현 절차는 [관리자 저장소 분리 검증](docs/admin-stage4.md)을 참고합니다.

### Cloudflare Pages 배포

1. 저장소를 포크한 뒤 Cloudflare Pages의 **Connect to Git**에서 포크의 `main` 브랜치를 연결합니다. 빌드 출력 디렉터리는 `public`으로 지정합니다. [라우팅 설정](public/_routes.json)에서 Functions 실행 범위를 관리하고, 없는 정적 경로에는 [404 페이지](public/404.html)를 표시합니다.
2. D1 `jungil-lost-and-found`와 비공개 R2 버킷 `jungil-lost-and-found-images`를 준비합니다. 사진은 Pages Function이 `/uploads/` 경로에서 제공합니다.
3. Pages의 **Settings → Functions → Bindings** 또는 [`wrangler.toml`](wrangler.toml)에서 D1을 `DB`, R2를 `IMAGES`로 연결합니다. 관리자 기능을 활성화할 때는 별도 D1 `jihs-lostnfound-admin`을 **Production의 `ADMIN_DB`**로 연결합니다. Production 바인딩을 재정의할 때도 `DB`와 `IMAGES`를 함께 지정합니다.
4. **Settings → Variables and Secrets**에서 아래 설정을 등록합니다. 관리자 시크릿은 Production에만 등록합니다. 새 DB 초기화 또는 기존 DB 마이그레이션을 완료한 뒤 코드를 배포합니다.
5. 빌드 로그에서 `otplib` 설치와 Functions 번들 성공을 확인합니다. 의존성 설치가 생략되면 빌드 설정을 확인하고 필요에 따라 빌드 명령에 `npm ci`를 지정합니다. 운영 주소에서 목록·상세·사진 조회를 확인합니다. Preview에서 API를 검증할 때는 운영과 분리된 D1·R2를 연결하고 Cloudflare Access로 접근을 제한합니다. [릴리스 검증 절차](docs/admin-stage5.md)

#### 환경 변수와 바인딩

| 설정 | 용도 |
| --- | --- |
| `DB`, `IMAGES` | 공개 게시물·댓글을 저장하는 D1과 사진을 저장하는 비공개 R2 |
| `PASSWORD_PEPPER` | 게시물·댓글 비밀번호 해시용 시크릿. 32자 이상의 임의 문자열 |
| `ANONYMOUS_ID_SECRET` | 익명 쿠키 서명용 시크릿. 최소 32자이며 인스턴스와 재배포 간 동일한 값 사용 |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | 자동 등록 방지 위젯 표시와 서버 검증 |
| `ADMIN_DB` | Production 전용 D1. 관리자 계정, TOTP 상태, 감사 로그 및 요청 제한 저장 |
| `ADMIN_TOKEN`, `ADMIN_SESSION_SECRET` | 기존 관리자 최초 등록 토큰과 15분 세션 서명 키. 각각 최소 32자 |
| `ADMIN_TOTP_SECRET` | 기존 관리자용 Base32 TOTP 키. 디코딩 후 최소 20바이트 |
| `ADMIN_PASSWORD_PEPPER` | 관리자 비밀번호 검증 전용 시크릿. 최소 32자 |
| `ADMIN_TOKEN_<발급 ID 대문자>`, `ADMIN_TOTP_SECRET_<발급 ID 대문자>` | 추가 관리자별 등록 토큰과 인증 앱 키 |
| `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` | Cloudflare Access 사용 시 함께 설정하는 팀 호스트와 애플리케이션 AUD |

관리자 시크릿은 역할마다 다른 값으로 발급하며, 실제 값은 Cloudflare의 암호화된 Secret으로 관리합니다. `ADMIN_DB`나 필수 관리자 설정이 빠지거나 Access 변수 하나만 설정되면 관리자 API는 `503`을 반환합니다.

#### D1 초기화와 마이그레이션

- **새 DB**는 공개용 [`cloudflare/schema.sql`](cloudflare/schema.sql)과 관리자용 [`cloudflare/admin/schema.sql`](cloudflare/admin/schema.sql)로 각각 초기화합니다.
- **기존 DB**는 실제 스키마와 적용 이력을 대조한 뒤 누락된 마이그레이션만 코드 배포 전에 적용합니다. 원격 적용 전 SQL과 롤백 파일을 검토하고, 백업 또는 Time Travel 복원 지점을 확보합니다. 공개 DB와 관리자 DB의 마이그레이션 번호는 독립적으로 관리합니다.
- **이 프로젝트의 운영 DB**에는 공개 DB `0001`~`0005`, 관리자 DB `0001`~`0004` 적용이 완료되어 있습니다. 운영에서는 해당 파일을 다시 실행하지 않습니다. 적용·롤백 절차는 [관리자 계정](docs/admin-accounts.md), [활동 로그](docs/admin-activity-logs.md), [신고](docs/content-reports.md), [이용자 차단](docs/user-blocks.md) 문서를 참고합니다.
- **신고 검토·사진 정리 업데이트**는 공개 DB의 `0006_moderator_review_only.sql`과 `0007_queue_detached_photos.sql`을 순서대로 적용한 뒤 Pages와 자동 정리 Worker를 배포합니다. `0006_moderator_review_only.sql`은 신고에 따른 자동 숨김을 중단하고 기존 상태를 보존합니다. `0007_queue_detached_photos.sql`은 교체·삭제된 사진을 재시도 가능한 큐에 기록합니다.

### 관리자 운영

- **최초 설치**에서는 운영자가 개인 터미널에서 `openssl rand -base64 32`로 등록 토큰·세션 키·관리자 비밀번호용 키를 각각 생성합니다. `node scripts/admin-totp-setup.mjs`로 TOTP를 설정한 뒤 Production 시크릿에 등록합니다.
- **계정 등록**은 관리자 페이지의 **새로 등록**에서 시작합니다. 발급 토큰과 OTP를 확인하고 5분 안에 ID와 비밀번호를 설정합니다. 이후에는 ID·비밀번호·OTP로 로그인하며 세션은 15분 동안 유효합니다. 기존 관리자는 현재 토큰과 인증 앱으로 등록합니다. [관리자 경로 및 배포 절차](docs/admin-path-cron.md) · [등록·로그인 API](docs/admin-accounts.md)
- **추가 관리자**는 `node scripts/admin-credentials-setup.mjs`로 개인별 토큰과 TOTP 키를 준비합니다. 기존 관리자 설정을 유지한 상태에서 개인별 시크릿을 Production에 추가합니다. 등록이 끝난 뒤 해당 관리자의 최초 등록 토큰만 제거할 수 있습니다. [추가 관리자 자격 증명 준비](docs/admin-credential-preparation.md)
- **게시물 관리와 감사**에서는 숨김·복구·영구 삭제 및 신고 검토를 처리합니다. 일반 영구 삭제는 숨김 후 7일이 지나야 가능하며, 긴급 삭제에는 별도 확인이 필요합니다. 콘텐츠 변경 전에 `ADMIN_DB`에 감사를 기록합니다. 콘텐츠 변경 후 감사 완료 기록이 실패하면 변경은 적용된 상태로 남고, **활동 로그**에서 완료 확인이 필요한 작업을 확인할 수 있습니다. [활동 로그와 실패 처리](docs/admin-activity-logs.md)
- **접근과 복구**에서는 선택적으로 Cloudflare Access로 관리자 페이지와 `/api/admin/*`를 함께 보호합니다. 로그아웃은 현재 세션을 서버에서 차단합니다. 인증 앱을 분실하면 운영자가 해당 관리자 TOTP 키를 교체한 뒤 재배포합니다. [관리자 인증·배포 문서](docs/admin-stage4.md) · [추가 관리자 자격 증명 관리](docs/admin-credential-preparation.md)

### 자동 정리 Worker

[`workers/resolved-post-cleanup/`](workers/resolved-post-cleanup/)를 별도 Worker로 배포하고 Pages와 같은 `DB`·`IMAGES`를 연결합니다. Cron 실행 시 찾음 처리 후 달력 기준 한 달이 지난 공개 게시물을 정리합니다. 게시물과 댓글을 D1에서 삭제하고 연결된 사진을 R2에서 삭제합니다.

후보를 고를 때와 삭제할 때 모두 공개 상태를 확인합니다. 숨김 게시물은 관리자 검토 대상으로 보존하며, 복구된 게시물은 기존 찾음 처리 시각을 기준으로 정리 대상이 될 수 있습니다. [Worker 배포와 숨김 게시물 보호](docs/admin-path-cron.md)

### 공개 서비스 보안 운영

| 기능 | 운영 기준 |
| --- | --- |
| [익명 식별](docs/anonymous-identity.md) | 180일 HttpOnly 쿠키로 공개 글·댓글 작성자를 식별하고 신고·차단·비밀번호 입력 제한에 사용합니다. 관리자 인증은 별도입니다. |
| [비밀번호 반복 입력 제한](docs/password-attempt-limits.md) | 같은 쿠키와 대상은 10분에 10회, 쿠키 전체는 분당 60회까지 허용합니다. 한도를 넘으면 재시도 가능 시점을 응답하며, 반복 시도에는 추가 Turnstile 인증을 요구할 수 있습니다. |
| [게시물·댓글 신고](docs/content-reports.md) | 쿠키당 대상별 1회, 전체 시간당 20회까지 요청할 수 있습니다. 신고는 관리자 검토 목록에 쌓입니다. 관리자는 숨김·신고 반려·숨김 복구·영구 삭제를 할 수 있습니다. |
| [이용자 차단](docs/user-blocks.md) | 작성 당시의 익명 쿠키를 기준으로 사유를 기록하고 기간제 또는 영구 차단을 적용합니다. 차단 안내에는 기간·해제 예정 시각·사유를 표시하며, 관리자는 **차단된 유저** 탭에서 조회·해제합니다. |

### 코드 구성

- [`public/`](public/)에 화면·브라우저 코드·정적 자산을 둡니다.
- [`functions/`](functions/)에 Pages API·사진 제공·관리자 인증과 운영 로직을 둡니다.
- [`server.js`](server.js)와 [`server/`](server/)에 로컬 실행 서버와 파일 저장·입력 검증 로직을 둡니다.
- [`cloudflare/`](cloudflare/)에 공개·관리자 DB의 스키마, 마이그레이션, 롤백 SQL을 둡니다.
- [`workers/`](workers/)에 정기 정리 Worker를, [`tests/`](tests/)에 API·UI 동작과 보안 회귀 테스트를 둡니다.

## 라이선스 및 이미지 출처

© 2026 mchany. All rights reserved. 학교 로고와 이미지는 각 권리자의 이용 조건을 따릅니다.

- [`school-emblem.png`](public/school-emblem.png)는 [중일고등학교](https://jungilhs.djsch.kr)의 교표입니다.
- [`school-emblem-dark.png`](public/school-emblem-dark.png)와 [`thumbnail.png`](public/thumbnail.png)는 해당 교표를 바탕으로 제작했습니다.

학교 로고와 이미지를 재사용하려면 권리자의 허가나 자료별 이용 조건을 먼저 확인해야 합니다.
