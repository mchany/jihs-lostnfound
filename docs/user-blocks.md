# HMAC 기반 이용자 차단

기준 커밋: `33bbc58fb05100e3d65044b5ccb1f0aac20d8802`.

## 기존 API·운영 DB 확인

2026-10-26 Cloudflare 연결로 Production 배포가 기준 커밋임을 확인했어요. 콘텐츠 DB는 `jungil-lost-and-found` (`DB`), 관리자 인증 DB는 `jihs-lostnfound-admin` (`ADMIN_DB`)예요. DB는 스키마·집계만 조회했으며 데이터·시크릿·코드 배포는 변경하지 않았어요. Pages 프로젝트의 Fail open 설정은 아래 기록대로 Fail closed로 전환했어요.

작업 중 마지막 운영 조회에서는 별도로 반영된 `3614452` (`Delete LICENSE`) 배포가 확인되었어요. 이 작업 브랜치의 기준은 요청대로 `33bbc58`을 유지해요.

- 공개 비밀번호 확인·수정·삭제·해결 처리에는 `passwordAttemptKeys()`가 생성한 pair/burst/network/failure HMAC 버킷을 `DB.rate_limits(key, count, reset_at)`에 저장해요. pair는 IP·대상 종류·ID별, network/burst는 IP별이며 만료 시각은 Unix 밀리초예요.
- 신고 API `POST /api/posts/:id/report`, `POST /api/posts/:id/comments/:commentId/report`는 같은 함수의 pair HMAC을 `content_reports.reporter_hash`에 저장해요. UNIQUE `(post_id, COALESCE(comment_id, ''), reporter_hash)`로 평생 중복을 막고, 별도 `report:<HMAC>` 키로 IP당 시간당 20회 요청을 제한해요.
- 운영 조회 당시 비밀번호 HMAC 제한 행 3개, 신고 제한 행 1개, 신고 기록 2개였어요. 게시물·댓글에는 작성자 IP나 HMAC 컬럼이 없었어요. ADMIN_DB의 기존 감사 테이블은 고정된 action/event_type만 허용해요.

## 식별자와 만료

새 `passwordNetworkToken()`은 기존 비밀번호 network 버킷과 **정확히 같은** 식별자를 반환해요. `PASSWORD_PEPPER`를 키로 아래 문자열을 HMAC-SHA256 서명하고 `public-password:v1:network:<64자리 hex>`로 저장해요.

```json
["public-password:v1:", "network", "<CF-Connecting-IP>"]
```

게시물과 댓글을 처음 작성할 때 `author_token`에 저장하고 수정·신고 시에는 바꾸지 않아요. 기존 pair·burst·failure·신고 계산과 제한 카운터는 유지해요. 원문 IP·시크릿은 저장하지 않으며 식별자 자체는 공개·관리자 API 응답이나 브라우저 저장소에 노출하지 않아요.

`user_blocks`의 토큰별 행은 차단 상태 세트예요. `token`, 작업 UUID `id`, `duration`, `expires_at`, 관리자 ID `actor_id`, 대상 종류·UUID·닉네임과 `created_at`을 포함해요.

| 선택 | API duration | expires_at |
| --- | --- | --- |
| 1일 | `1d` | 서버 요청 처리 시각 + 86,400,000ms |
| 1주일 (7일) | `7d` | 서버 요청 처리 시각 + 604,800,000ms |
| 영구 | `permanent` | NULL |

`expires_at IS NULL OR expires_at > Date.now()`일 때만 차단해요. 만료 시각과 정확히 같아지면 바로 접근을 허용하므로 Cron·정리 작업은 필요 없어요. 만료 행도 이력 확인을 위해 보관해요. 다시 차단하면 선택한 기간을 그 시점부터 새로 적용하며 기존 기간을 대체해요. 원문 삭제·해결 게시물 정리로 차단이 풀리지 않도록 콘텐츠 FK를 두지 않았어요.

이것은 계정이나 물리적 기기 식별이 아닌 **IP 기반 식별**이에요. 같은 학교·가정의 공용 IP를 쓰는 이용자는 함께 차단되고 IP가 바뀌면 다른 이용자로 취급돼요. 쿠키 삭제·브라우저 변경·클라이언트 UUID·X-Forwarded-For 변경으로는 같은 연결 IP의 차단을 우회할 수 없어요. IPv4·IPv6 문자열은 기존 비밀번호 HMAC과 동일하게 Cloudflare가 제공한 값을 그대로 사용해요. `PASSWORD_PEPPER` 교체는 기존 비밀번호와 HMAC 식별 전체에 영향을 주므로 차단 해제 수단으로 교체하지 않아요.

## 관리자 UI·API

게시물 목록·상세·댓글·신고 검토의 닉네임 옆에 `차단` 버튼이 있어요. 누르면 기간 선택 대화상자가 열리고 `차단`으로 적용해요. 취소·Escape는 요청을 보내지 않으며 연속 클릭은 한 번만 처리해요. 현재 차단 중이면 만료 시각 또는 영구 상태를 함께 표시해요.

- `POST /api/admin/posts/:id/block`
- `POST /api/admin/comments/:id/block`

본문은 `{"duration":"1d"}`처럼 duration 한 항목만 허용해요. 만료 시각·HMAC은 클라이언트에서 받지 않아요. 최대 1KiB 본문, 관리자 세션·계정 상태·Access·요청 제한·Origin 정책은 기존 인증 체계를 사용해요. 미인증은 401, 출처 불일치는 403, 없는 대상은 404, 식별 정보가 없는 과거 글은 409, 잘못된 기간·본문은 400이에요. 관리자 목록에는 `canBlock`, `authorBlocked`, `blockExpiresAt`만 추가해요.

과거 게시물·댓글의 작성자 IP는 저장하지 않았으므로 복원할 수 없어요. 신고 HMAC은 **신고자**의 것으로 작성자에게 연결하면 안 돼요. 기존 글에는 `author_token = NULL`을 유지하고 버튼을 비활성화하며 이유를 표시해요. 새 코드 배포 후 작성한 콘텐츠부터 차단할 수 있어요.

관리자도 같은 IP라면 차단돼요. 대화상자에서 이 영향을 안내하고, 자신과 같은 네트워크를 차단한 응답에는 `blocksCurrentNetwork: true`를 넣어요. 화면이 새로고침되어 403을 표시해요. 별도의 관리자 우회 경로나 차단 해제 UI는 없어요. 잘못 적용한 차단은 Cloudflare 계정에 접근 가능한 운영자가 아래처럼 정확한 대상 작업 UUID를 조회해 복구할 수 있어요. `id`는 식별 HMAC이나 인증 비밀이 아니에요.

```sql
SELECT id, actor_id, target_type, target_id, duration, expires_at, created_at FROM user_blocks;
-- 확인한 한 작업만 만료 처리. 재실행은 이전 id가 바뀌었으므로 영향을 주지 않아요.
UPDATE user_blocks SET id = '<새 UUID>', duration = '1d', expires_at = 0,
  actor_id = '<복구 운영자 ID>', created_at = '<현재 UTC ISO 시각>'
WHERE id = '<확인한 차단 작업 UUID>';
```

차단 추가·변경은 같은 DB 트리거에서 `user_block_events`에 기록해요. 이벤트 쓰기 실패 시 차단도 롤백돼요. 이벤트는 UPDATE·DELETE·동일 ID REPLACE/UPSERT를 거부하고 원문 삭제 후에도 남아요. 활동 로그는 이 이력과 ADMIN_DB의 기존 로그를 합쳐 시간·ID 커서로 조회해요. 모든 활동/게시물·댓글 관리 필터에 차단 관리자·대상 닉네임·기간·만료(KST)를 표시하며 로그인·로그아웃 필터는 ADMIN_DB만 조회해요. ADMIN_DB 구조나 기존 감사 이벤트를 변경할 필요가 없어요.

## 전체 사이트 접근 검사

루트 `functions/_middleware.js`와 `_routes.json`의 `include: ["/*"]`, 빈 exclude로 HTML·정적 JS/CSS·업로드 이미지·공개 API·관리자·없는 경로까지 모든 메서드를 검사해요. 요청마다 D1 `first-primary` 세션에서 만료를 확인하고, 차단 중이면 하위 핸들러·R2·정적 파일을 읽기 전에 HTTP 403과 `403 Forbidden`을 반환해요. IP·시크릿·DB/테이블이 없거나 조회가 실패하면 503으로 닫아요.

응답에 `Cache-Control`, `CDN-Cache-Control`, `Cloudflare-CDN-Cache-Control: no-store`를 적용해요. 공개 이미지 핸들러의 기존 캐시 헤더도 최종 미들웨어 응답에서는 대체돼요. HEAD는 본문을 보내지 않고 기존 CSP·관리자 보안 헤더는 유지해요. 모든 경로가 Functions·D1 검사를 거치므로 정적 요청에도 실행·조회 비용이 발생해요. 새 배포 전 이미 브라우저에 저장되었거나 열린 콘텐츠를 소급 회수할 수는 없어요.

구현은 [Pages middleware](https://developers.cloudflare.com/pages/functions/middleware/), [전체 경로 라우팅](https://developers.cloudflare.com/pages/functions/routing/), [D1 Sessions](https://developers.cloudflare.com/d1/worker-api/d1-database/#withsession) 문서를 확인했어요.

## 배포 순서

이 브랜치는 운영 DB 조회와 코드 커밋을 수행했어요. 운영에 기능을 활성화하려면 **콘텐츠 DB에만** 아래 마이그레이션을 한 번 적용한 뒤 코드를 배포해요. 기존 0001·0002 또는 전체 schema.sql을 운영에 재실행하지 않아요.

```sh
npx wrangler d1 execute DB --env production --remote --file cloudflare/migrations/0003_user_blocks.sql
```

`posts.author_token`, `post_comments.author_token`, `user_blocks`, `user_block_events`와 감사 트리거만 추가해요. 기존 게시물·댓글·사진·비밀번호·숨김·신고·제한 기록을 보존해요. 새 시크릿과 ADMIN_DB 마이그레이션은 없어요. 적용 전 Time Travel 북마크·행 수·스키마를 기록하고 적용 후 보존 여부를 확인해요. 실패 시 새 코드를 배포하지 않아요. 마이그레이션 없이 배포하면 전체 요청이 503이 될 수 있어요.

Preview에는 현재 PASSWORD_PEPPER가 없어 이 미들웨어가 503을 반환해요. Preview 검증에는 **격리된 DB/R2와 테스트용 PASSWORD_PEPPER**가 필요해요. `npm start`의 JSON 서버는 관리자 API가 없는 별도 개발 서버이므로 이 Pages 차단 기능을 제공하지 않아요.

2026-10-26 운영 조회에서 Production·Preview 모두 `fail_open: true`였어요. [Cloudflare 공식 문서](https://developers.cloudflare.com/pages/functions/routing/#fail-open--closed)에 따르면 할당량 소진 시 정적 파일이 미들웨어 없이 제공될 수 있으므로, 사용자 승인 범위에서 프로젝트 설정 두 곳을 `fail_open: false`로 변경하고 재조회했어요. D1/R2 바인딩·환경 변수 이름/유형·호환성 날짜를 재확인했으며 기존 배포 ID는 바뀌지 않았어요. 새 배포 후에도 **Settings → Runtime → Fail open / closed → Fail closed**인지 확인해요. 이 설정은 Wrangler Pages 설정 파일에 지원되는 필드가 아니므로 `wrangler.toml`에 임의 옵션을 추가하지 않았어요.

롤백할 때는 추가 데이터·감사 이력을 남긴 채 이전 코드로 되돌려요. 이전 코드에는 차단 검사가 없으므로 롤백 시 차단 효력이 사라진다는 점을 고려해야 해요.

## 검증

- `npm test`: 기존 120개와 차단 API·만료·UI·감사·마이그레이션 테스트 16개, 총 136개 통과.
- 기존 HMAC 계산을 독립적인 Node HMAC 구현과 비교해 형식·값의 호환성을 확인했어요. 동일 IP·다른 닉네임, 댓글 작성자·수정자·신고자 구분, 원문 삭제 후 차단, 기간 변경, 감사 실패 원자성, 만료 직전·정확한 만료 시각, 영구 차단, 임의 본문·권한·헤더, 응답 식별자 비노출, 여러 DB 로그의 동일 시각 페이지 이동을 검증했어요.
- Wrangler 4.152.0 `pages functions build` 통과. 빌드된 라우트는 `/*`, exclude 없음이에요.
- Windows workerd는 시작 중 access violation/stack overflow로 실행되지 않았어요. 실제 workerd·운영에서의 동작 확인은 완료하지 못했으며, 빌드된 번들을 Node와 SQLite D1 어댑터로 실행해 전체 경로 연결을 추가 검증했어요.
- 브라우저 자동화에서는 로컬 미리보기 연결이 시간 초과되어 화면의 시각 검증은 완료하지 못했어요. 기간 선택·취소·반복 클릭·요청 본문은 VM 기반 UI 테스트로 검증했어요.
