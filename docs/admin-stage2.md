# 관리자 도구 2단계 — 로컬 DB 기준 구현·검증

사용자의 추가 지시에 따라 1단계 로컬 커밋 `4d5a81319d404f6c84ded30f800badf34d8bf25b`을 기준으로 작업했다. 1단계의 DB는 영구 저장된 운영 복제본이 아니라 Node의 메모리 SQLite 테스트 DB였다. 이번 단계도 같은 D1 어댑터와 1단계 최종 스키마를 사용하는 로컬 테스트 DB로 구현·검증했다. 운영 데이터를 복사하거나 실제 사용자 게시물을 테스트에 사용하지 않았다.

로컬 DB의 posts와 post_comments에서 hidden INTEGER DEFAULT 0 및 hidden_at TEXT를 확인했다. 1단계 헬퍼 requireAdmin/checkAdminOrigin/adminJson/recordAdminAction, 로그인·세션 경로 및 마이그레이션 파일이 존재함도 확인했다. 이전 읽기 전용 점검에서 운영 D1에는 이 컬럼과 관리자 테이블이 아직 없었다. 이번 지시로 로컬을 작업 기준으로 전환했으며 운영 D1 쓰기, GitHub 푸시, Preview·Production 배포는 하지 않았다. 1단계 마이그레이션 파일과 schema.sql을 변경하지 않았다. UI도 만들지 않았다.

## 변경 파일별 요약

| 파일 | 내용 |
| --- | --- |
| `functions/api/[[path]].js` | 공개 목록·상세에서 숨김 게시물 제외. LEFT JOIN ON에 c.hidden=0 추가. 모든 공개 댓글 응답에서 숨김 제외. 숨김 댓글의 공개 수정·삭제도 404. 공개 응답 필드는 그대로이며 5xx에 민감정보 없는 오류 로그 추가 |
| `functions/uploads/[filename].js` | 해당 사진을 참조하는 숨김 게시물이 하나라도 있으면 R2 조회 전에 404. 참조 없는 파일은 기존 조회 유지. 성공 응답 캐시 설정은 변경하지 않음 |
| `functions/_shared/admin-moderation.js` | 관리자 목록·검색·커서·상세, 게시물/댓글 숨김·복구·7일 삭제·강제 삭제, 관리자 사진 조회. 모든 입력 SQL 값 바인딩, 관리자 응답 컬럼 명시, 세션·출처 검사 |
| `functions/_shared/admin.js` | 기존 감사 헬퍼에 트랜잭션 내 지연 실행 옵션 추가. 관리자 오류 응답과 안전한 5xx 로깅 공통화. 기존 로그인·세션·TOTP·제한 동작 유지 |
| `functions/_shared/photos.js` | 기존 deletePhoto와 동일한 파일명 검증·R2 삭제 로직을 공용 헬퍼로 이동 |
| `functions/api/admin/posts/index.js` | 관리자 게시물 목록 경로 진입점 |
| `functions/api/admin/posts/[[path]].js` | 관리자 게시물 상세·숨김·복구·삭제 경로 진입점 |
| `functions/api/admin/comments/[[path]].js` | 관리자 댓글 숨김·복구·삭제 경로 진입점 |
| `functions/api/admin/uploads/[filename].js` | 관리자 사진 조회 경로 진입점 |
| `tests/admin-moderation.test.mjs` | 로컬 SQLite와 메모리 R2로 2단계 통합 동작·기존 공개 API 회귀 검증 |
| `docs/admin-stage2.md` | 이 보고서. 캐시 영향, Cron 점검, 수동 절차와 미실행 검증 포함 |

기존 정적 HTML/CSS/JS, 로컬 JSON 개발 서버, wrangler.toml, workers/resolved-post-cleanup/ 및 공유 resolved-cleanup.js는 변경하지 않았다. package.json과 package-lock.json도 바꾸지 않았으며 새 npm 의존성은 없다. 1단계 운영 문서는 당시 단계의 기록이며 공개 숨김 필터·관리자 조작 API의 현재 동작은 이 문서를 따른다.

## 관리자 API 동작

- GET `/api/admin/posts`: `{ posts, nextCursor }`. status는 all(기본)/visible/hidden. 기본 20개, 최대 50개이며 잘못된 limit/status/cursor는 400. `(created_at DESC, id DESC)` 순으로 조회하고 두 값을 base64url 커서로 전달한다. 같은 생성 시각의 항목도 중복·누락 없이 이어서 조회한다.
- q는 item/nickname/location에서 검색한다. 200자 제한이며 LIKE의 백슬래시·%·_를 이스케이프하고 값을 바인딩한다. 공백만 있으면 검색 조건을 생략한다.
- 관리자 목록의 commentCount는 숨김 포함 전체 댓글 수다. 공개 commentCount는 숨김 댓글을 제외한다.
- GET `/api/admin/posts/:id`: `{ post }`, 숨김 포함 전체 comments. 게시물과 댓글에 hidden/hiddenAt/deletableAfter를 제공한다. deletableAfter는 숨김 시각부터 7일 후의 UTC ISO 문자열이며, 표시 상태이거나 숨김 시각이 없거나 잘못되었으면 null이다. 실제 삭제 요청에서도 조건을 다시 검사한다.
- POST `.../hide`, `.../unhide`: `{ ok: true }`, 멱등 200. 이미 숨김인 항목은 최초 hidden_at을 유지해 반복 요청이 7일 대기를 연장하지 않는다. 복구하면 hidden_at을 NULL로 지우며 다시 숨기면 새 대기가 시작된다.
- DELETE 게시물/댓글: hidden=1이며 7일 경과 시만 성공한다. 그 외에는 지정된 409 문구를 반환한다. force 값이 정확히 1일 때만 우회하며 force_delete를 기록한다. 성공 시 `{ ok: true }`이다.
- ID는 UUID 형식을 검사한다. 형식 오류 400, 존재하지 않는 대상 404다. 관리자 응답에 비밀번호 파생값이나 인증 토큰 필드를 넣지 않는다.
- 상태 변경과 recordAdminAction의 조건부 감사 INSERT를 같은 D1 batch에 넣는다. 감사 저장 실패 시 상태 변경도 롤백한다. 삭제는 읽은 숨김 시각·상태·사진과 동일한 행에만 수행하며, 7일 조건을 SQL에서 재검사하므로 중간 복구·재숨김·사진 변경으로 잘못 삭제하지 않는다.
- 게시물 삭제의 D1 트랜잭션/CASCADE가 완료된 뒤 deletePhoto로 R2 사진을 지운다. R2 실패는 요청대로 민감정보 없는 console.error만 남기고 200 처리한다.
- 관리자 사진은 정확히 허용된 jpg/png/webp/gif 파일명만 조회하고 숨김 여부와 관계없이 R2에서 읽는다. R2의 공개 캐시·Expires 메타데이터를 전달하지 않고 no-store/nosniff를 설정한다.
- 모든 새 경로는 requireAdmin을 먼저 통과하며 POST/DELETE는 checkAdminOrigin도 통과한다. CORS 허용 헤더를 추가하지 않는다. 1단계 일반 관리자 제한을 그대로 적용한다.

## 공개 사진 캐시 영향 — 변경 없이 보고

현재 성공 응답은 다음 설정을 그대로 사용한다.

```http
Cache-Control: public, max-age=31536000, immutable
```

사진을 새로 요청해 Functions까지 도달하면 숨김 확인 후 404가 된다. 그러나 이미 브라우저나 중간 캐시에 저장된 사진은 최대 1년 동안 재검사 없이 표시될 수 있다. 따라서 이번 코드만으로 이미 캐시된 사진의 즉시 차단을 보장할 수 없다. 숨김 시의 404에는 no-store를 넣어 복구 후에도 오래된 404가 남지 않게 했다. 실서비스 CDN의 별도 캐시 규칙은 이번 로컬 작업에서 변경·검증하지 않았다.

승인 후 검토할 개선안은 성공 응답을 `public, max-age=60, must-revalidate`로 줄이고 immutable을 제거하는 것이다. 이 경우 새 정책으로 받은 응답의 브라우저 재확인 지연을 약 60초로 줄일 수 있지만, 이전 1년 정책으로 이미 저장된 브라우저 캐시까지 즉시 소급 변경되지는 않는다. CDN 캐시가 별도 규칙으로 강제되고 있다면 그 정책과 기존 캐시도 별도로 검토해야 한다. 헤더 변경·캐시 purge·Cloudflare 설정 변경은 하지 않았다.

또한 요청하신 두 규칙, 즉 'R2 삭제 실패에도 DB 삭제는 성공 처리'와 '참조 게시물이 없는 사진은 기존 공개 조회 유지'를 함께 적용하면, R2 삭제 실패로 남은 고아 사진은 원래 URL을 아는 사용자가 조회할 수 있다. 재시도 큐를 추가하거나 고아 사진 정책을 바꾸지 않았으며, 이는 요청된 실패 처리의 알려진 한계다.

## Cron Worker 읽기 점검 — 수정 없음

Worker는 `functions/_shared/resolved-cleanup.js`를 호출한다. 후보 SQL은 resolved=1 및 resolved_at이 현재 시점에서 한 달 전 이하인 게시물을 고르며 hidden 조건이 없다. 따라서 숨김 상태인 해결 게시물도 자동 삭제 후보가 되고, 숨긴 지 7일 미만이어도 resolved_at 조건을 만족하면 이 기존 Worker가 정리할 수 있다. 7일 보호 규칙은 이번 관리자 삭제 API에 적용되며 기존 Cron에는 적용되지 않는다.

후보당 댓글과 게시물을 지우고 사진은 기존 정리 큐로 처리하는 구조다. 실제 사진 처리에는 기존 경로 검증도 적용된다. wrangler.toml의 Cron은 `0 15 * * *`로 매일 UTC 15:00, 한국 시간 다음 날 00:00에 해당한다. 원격에서 이 Worker를 실행하거나 설정을 바꾸지 않았다.

## 로컬 검증 결과

Node 24.22.1의 node:test로 기존 17개와 새 12개, 총 29개 테스트가 통과했다.

- 모든 새 관리자 경로에서 인증 없음/만료/변조/원본 관리자 토큰을 401로 거절하고 no-store/nosniff·CORS 미허용을 확인했다.
- 게시물 숨김 후 공개 목록·상세·비밀번호 확인·댓글 작성·PUT·DELETE가 404, 공개 사진이 404, 관리자 사진·상세는 200임을 확인했다. 복구 후 공개 조회가 돌아오고 숨김 필드가 공개 응답에 노출되지 않았다.
- 숨김 댓글이 목록·상세의 댓글 수와 공개 댓글 응답에서 빠지고, 복구 후 돌아옴을 확인했다.
- 게시물·댓글 7일 미만은 409, 정확한 7일 경계는 삭제 성공, force=1 성공과 force_delete 감사, 댓글 CASCADE 및 DB 완료 후 R2 호출을 확인했다. 시간 조정은 정확한 로컬 TEST ID의 hidden_at에만 적용했다.
- 같은 생성 시각을 가진 59개 로컬 TEST 게시물로 커서의 중복·누락 없음, 기본/최대 개수, 상태 필터와 LIKE 이스케이프 검색을 확인했다.
- 잘못된 ID·파일명·커서·검색어, 다른 출처의 POST/DELETE, 감사 실패 시 롤백, 삭제 도중 복구 경쟁 조건, R2 삭제 오류 로그의 인증값 비노출을 확인했다.
- 공개 게시물 작성·조회·비밀번호 확인·수정·댓글 CRUD·삭제, Turnstile 거절 시 기존 문구와 상태 코드, 기존 관리자 실패 잠금과 일반 제한 테스트가 통과했다. 실제 공개 API 코드에는 별도의 rateLimit 헬퍼가 없으며 새 공개 제한을 추가하지 않았다.
- 각 로컬 fixture의 게시물·댓글은 시작 0개에서 종료 0개, 메모리 R2도 0개다. 제목에 해당하는 item과 닉네임은 TEST 접두사를 사용했다. 정리는 정확한 ID/객체 키로 수행했다. 운영의 2개/2개 행과는 별개인 로컬 결과다.

의존성은 그대로다. 이번 npm audit 재시도는 registry.npmjs.org DNS 조회 ENOTFOUND로 실패해 최신 재감사는 확인하지 못했다. 1단계 마지막 성공 감사는 취약점 0건이었다. 현재 감사 실패를 새 '0건' 결과로 간주하지 않는다.

## 수동 단계와 미실행 검증

- 이 단계의 변경 패치는 1단계 로컬 커밋 위에 적용한다. 새 테스트는 1단계 최종 스키마를 메모리 SQLite에 읽으며 운영 연결을 사용하지 않는다. TOTP 테스트 벡터는 테스트 코드에만 있다. TOTP 설정 스크립트는 여전히 실행하지 않았다.
- 실제 Pages 동작 확인 전에 1단계 운영 마이그레이션, 관리자 시크릿 등록, 코드 푸시·배포에 대한 각각의 승인·사용자 작업이 필요하다. 이번 '로컬 DB 기준' 지시를 원격 쓰기 승인으로 간주하지 않았다.
- Pages의 의존성 설치·Functions 번들·실제 라우팅, 실브라우저 캐시·실제 R2·실제 Access 및 원격 TEST 검증은 하지 않았다. 로컬에는 Wrangler가 없어 허용 목록 외 도구를 추가 설치하지 않았다.
- 라우트의 상대 import와 실제 진입 함수 호출은 로컬에서 확인했다. Pages 공식 규칙상 구체적인 `/api/admin/posts/...`, `/comments/...`, `/uploads/...`가 기존 `/api/[[path]]`보다 우선한다. 다만 Pages 빌드/배포 로그로 확인한 결과는 아직 아니다.
- 기존 로컬 JSON 개발 서버에는 이번 관리자 경로를 연결하지 않았다. `npm start`는 기존 공개 개발 서버이며, 여기서 보고한 API 검증은 Pages Functions를 직접 호출하는 SQLite 통합 테스트다.
- 배포 후 원격 검증은 사용자가 제공하는 환경과 일회용 OTP가 있어야 진행한다. 전역 잠금 원격 테스트는 하지 않으며, IP 잠금 테스트는 한 번만 하고 Retry-After 기준 해제 시간을 보고해야 한다.
- 원격 TEST 게시물/댓글/사진 생성·삭제와 원격 7일 시뮬레이션은 이번에 하지 않았다. 추후에는 TEST ID를 정확히 지정하고 시작/종료 행 수를 확인해야 한다. 기존 사용자 행은 수정·삭제하지 않는다.

## 공식 문서

- [D1 batch 트랜잭션](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch)
- [R2 Workers API](https://developers.cloudflare.com/r2/api/workers/workers-api-usage/)
- [Pages 파일 기반 라우팅](https://developers.cloudflare.com/pages/functions/routing/)
- [Cloudflare Cache-Control](https://developers.cloudflare.com/cache/concepts/cache-control/)
