# 익명 쿠키 기반 이용자 차단

기준은 `codex/anonymous-identity-cookie`의 `0d4f72d`예요. 워크스페이스의 `codex/hmac-user-blocking` (`a729337`)에 있던 관리자 도구·기간·감사·전체 사이트 차단 구조를 가져와 식별 기준을 검증된 익명 쿠키로 교체했어요. 비밀번호·신고의 쿠키 제한과 기존 콘텐츠 비밀번호 해시는 유지해요.

## 작성자 식별과 차단

`functions/_shared/user-blocks.js`가 기존 `readAnonymousIdentity()`로 쿠키의 서명·형식·만료·origin을 검증해요. 검증된 ID를 포함한 `['user-block-cookie:v1', ID]` JSON의 **키 없는 SHA-256**을 계산하고 `cookie-author:v1:<64자리 hex>`를 사용해요. 쿠키 자체는 기존 `cookie@1.1.1` 기반에서 발급하며 HMAC은 쿠키 서명 검증에만 남아요. IP·PASSWORD_PEPPER·클라이언트 식별 헤더로 작성자나 차단 키를 만들지 않아요.

게시물·댓글 생성 시 `author_token`에 저장하고 수정·비밀번호 확인·신고로 덮어쓰지 않아요. 원문 쿠키·ID·서명·IP는 작성자·차단 테이블에 저장하지 않으며 식별 해시는 공개·관리자 응답에 노출하지 않아요. 신고·비밀번호 제한과도 다른 해시 용도를 사용해요.

같은 쿠키로 쓴 글·댓글은 같은 차단을 공유해요. 같은 학교 IP의 다른 쿠키는 영향을 받지 않고, 같은 쿠키의 IP 변경이나 만료 연장으로 차단이 풀리지 않아요. 계정·물리적 기기 인증은 아니므로 쿠키 삭제·만료·다른 브라우저·시크릿 창으로 새 ID를 발급받으면 기존 차단과 연결할 수 없어요. 영구 차단은 저장된 쿠키 ID에 만료가 없는 차단을 뜻해요.

| 선택 | API duration | 만료 |
| --- | --- | --- |
| 1일 | `1d` | 처리 시각 + 86,400,000ms |
| 1주일 | `7d` | 처리 시각 + 604,800,000ms |
| 영구 | `permanent` | NULL |

만료 시각과 정확히 같아지면 접근을 허용해요. 재차단은 선택한 기간을 처리 시점부터 다시 적용하고 이전 기간을 대체해요. 원문 삭제·자동 정리로 차단이 풀리지 않도록 콘텐츠 FK를 두지 않았어요.

## 작성 시 쿠키 준비

공통 브라우저 API는 새 글·댓글 생성도 `ensureAnonymousIdentity()`로 발급·재전송 확인을 마친 뒤 보내요. 쿠키가 차단되면 작성 요청을 보내지 않고 안내해요. 이후 428 `ANONYMOUS_ID_REQUIRED`를 받으면 쿠키를 다시 준비해 원래 본문으로 최대 한 번 재시도해요.

서버는 쿠키와 같은 사이트의 Origin·Sec-Fetch-Site를 **작성 Turnstile 검증·비밀번호 해시·사진 업로드·DB 변경 전에** 확인해요. 쿠키 누락·위조·만료·중복·다른 origin의 쿠키는 428, 출처 거절은 403, 식별 설정 오류는 503이에요. 428에서는 Turnstile을 소비하지 않으므로 준비 후 같은 작성 토큰을 보낼 수 있어요. 작성 API나 미들웨어는 쿠키를 직접 발급·갱신하지 않아요.

## 관리자 UI·API와 감사

게시물 목록·상세·댓글·신고 검토의 작성자 옆에 `차단` 버튼이 있어요. 기간 선택 후 확인해야 적용하고 취소·Escape는 요청을 보내지 않아요. 연속 클릭은 한 번만 처리해요. 현재 차단 중이면 만료 또는 영구 상태를 표시해요.

- `POST /api/admin/posts/:id/block`
- `POST /api/admin/comments/:id/block`

본문은 `{"duration":"1d"}`처럼 허용된 기간 한 항목만 받아요. 최대 1KiB이며 쿠키 ID·해시·만료 시각을 클라이언트에서 받지 않아요. 기존 관리자 세션·계정 상태·Access·요청 제한·Origin 정책을 사용해요. 응답에는 `canBlock`, `authorBlocked`, `blockExpiresAt`만 작성자 상태로 노출해요.

작성자 식별자가 없거나 구 HMAC 형식인 글은 차단 버튼을 비활성화하고 차단 API도 409로 거절해요. 열람자·수정자·신고자의 ID를 과거 작성자에게 연결하지 않아요. 새 코드 배포 후 쿠키 기준으로 작성한 콘텐츠부터 사용할 수 있어요.

관리자도 같은 쿠키를 사용하면 차단돼요. 자신과 같은 쿠키를 차단한 응답은 `blocksCurrentBrowser: true`이며 화면이 새로고침되어 403을 표시해요. 관리자 우회나 별도 차단 해제 UI는 기존 도구처럼 제공하지 않아요.

`user_blocks` 삽입·기간 변경과 `user_block_events` 감사 추가는 같은 DB 트리거에서 커밋해요. 감사 실패는 차단까지 롤백해요. 감사 이벤트는 UPDATE·DELETE·같은 ID의 REPLACE/UPSERT를 거부하고 원문 삭제 후에도 보존해요. 활동 로그는 콘텐츠 DB의 차단 이력과 ADMIN_DB의 기존 이벤트를 시간·ID 커서로 합쳐 보여줘요. 인증 활동 필터는 ADMIN_DB만 조회해요. ADMIN_DB 마이그레이션은 필요 없어요.

잘못된 차단을 복구해야 하면 운영자가 정확한 작업 UUID를 확인하고 하나만 만료 처리할 수 있어요. 아래 명령은 자동 실행하지 않아요.

```sql
SELECT id, actor_id, target_type, target_id, duration, expires_at, created_at FROM user_blocks;
UPDATE user_blocks SET id = '<새 UUID>', duration = '1d', expires_at = 0,
  actor_id = '<복구 운영자 ID>', created_at = '<현재 UTC ISO 시각>'
WHERE id = '<확인한 차단 작업 UUID>';
```

## 전체 사이트 검사

루트 `functions/_middleware.js`와 `_routes.json`의 `include: ["/*"]`, 빈 exclude로 HTML·정적 파일·이미지·공개 API·익명 쿠키 API·관리자·없는 경로까지 모든 메서드를 검사해요. 유효한 쿠키가 있으면 D1 `first-primary` 세션에서 차단을 확인해요. 차단 중이면 하위 핸들러·R2·정적 파일을 읽기 전에 403과 `403 Forbidden`을 반환해요.

쿠키가 없는 첫 방문자는 페이지를 열고 기존 발급 API를 사용할 수 있어요. 유효하지 않은 쿠키도 차단 대상 ID로 인정하지 않으며 작성·비밀번호·신고 API가 각각 428로 거절해요. 익명 시크릿 설정 오류나 유효한 ID의 차단 저장소 조회 실패는 503으로 중단해요. 쿠키를 지워 새 ID를 받는 것까지 방지하는 장치는 아니에요.

모든 최종 응답에 브라우저·CDN `no-store`와 `nosniff`를 적용해요. HEAD에는 본문이 없고 기존 CSP 등 헤더를 유지해요. 정적 요청도 Functions를 거치고 유효한 쿠키가 있으면 D1 조회가 발생해요. 이미 캐시되었거나 열린 콘텐츠를 소급 회수할 수는 없어요.

## 스키마 전환과 배포 순서

구현 단계에는 코드·마이그레이션 작성과 커밋·푸시만 수행했어요. 이후 사용자의 명시적 요청으로 운영 DB에 적용한 기록은 아래에 있어요. 운영 DB에서는 0003·0004를 다시 실행하지 않아요. 다른 DB 활성화 전에는 실제 스키마·마이그레이션 이력과 Time Travel 북마크를 확인해 주세요.

1. 신고 스키마까지만 있는 기존 DB라면 `0003_user_blocks.sql`을 한 번 적용하고 이어서 `0004_cookie_user_blocks.sql`을 적용해요.
2. HMAC 차단 스키마인 0003이 이미 적용된 DB는 **0004만** 적용해요. 0003을 재실행하지 않아요.
3. 새 빈 DB는 현재 `cloudflare/schema.sql`로 초기화해요. 기존 DB에 전체 스키마나 0001·0002를 재실행하지 않아요.
4. 기존 익명 쿠키용 `ANONYMOUS_ID_SECRET`을 Production/격리 Preview에 유지하고 코드를 배포해요. 비밀번호용 PASSWORD_PEPPER·Turnstile 및 기존 DB/R2/ADMIN_DB 설정도 유지해요.

0003은 원본 HMAC 차단 스키마를 보존한 이력이고, 0004가 활성 테이블을 쿠키 전용으로 교체해요. 기존 HMAC 차단 행은 `retired_hmac_user_blocks`로 옮겨 보존하지만 판정에 사용하지 않아요. 기존 `author_token`과 불변 `user_block_events`는 수정하지 않아요. HMAC과 쿠키는 역변환할 수 없으므로 기존 차단을 새 ID로 자동 승계하지 않아요. 게시물·댓글·비밀번호·사진·신고·제한 카운터는 유지해요.

Pages의 Runtime 설정이 **Fail closed**인지 확인해야 해요. Functions 할당량 소진 시에도 정적 파일이 미들웨어를 우회하지 않도록 하는 설정이에요. 운영 DB 적용 전 조회에서 Production은 Fail closed이고 익명 시크릿도 등록된 것을 확인했으며 설정을 변경하지 않았어요. 다른 DB에 마이그레이션 없이 배포하면 작성·관리자·유효한 쿠키 요청이 실패할 수 있어요.

코드를 이전 `0d4f72d`로 롤백하면 추가 데이터·감사를 남길 수 있지만 차단 검사는 사라져요. 쿠키 전용 스키마에 구 HMAC 차단 코드를 다시 배포하면 안 돼요. `npm start` JSON 서버는 관리자 API가 없는 별도 개발 서버이므로 이 Pages 관리자 차단 기능을 제공하지 않아요.

## 검증

`npm test` 전체 163개가 통과했어요. 같은 IP의 독립 쿠키, IP 변경·쿠키 갱신 후 차단 유지, 글·댓글 작성자와 수정자·신고자 구분, 1일·7일·영구 및 정확한 만료, 원문 삭제 후 차단, 재차단·감사 실패 롤백·불변 로그·병합 페이지 이동·본문과 권한·식별자 비노출을 검증해요. 유효하지 않은 쿠키는 작성 Turnstile·업로드·DB 변경 전에 거절하고 처음 방문자는 쿠키를 발급받을 수 있는 것도 확인했어요. 기존 신고·비밀번호·관리자 테스트를 유지했어요.

Wrangler 4.152.0 Pages Functions 빌드를 통과했어요. 생성 번들·Node·SQLite D1 어댑터로 전체 경로 연결을 추가 검증하며, 네이티브 workerd나 운영 배포 검증과 구분해요.

## 운영 스키마 적용 기록

2026-10-26 17:04 KST경 사용자의 요청으로 Cloudflare 연결을 통해 적용했어요.

- Pages `jihs-lostnfound` Production의 실제 `DB` 바인딩은 `jungil-lost-and-found` (`eb818f90-3064-4032-ab45-d73d87849120`)임을 확인했어요. Preview의 DB도 같은 리소스를 가리켜 스키마를 공유해요.
- 적용 전 Time Travel bookmark: `0000010d-00000000-00005110-1ed68734b425c098f68aaa6537bf1c50`.
- 적용 전 게시물·댓글·신고가 모두 0건이고 차단 스키마가 없어서, 저장소의 0003 다음 0004를 한 SQL 배치로 적용했어요. 총 16개 문장이 모두 성공했어요. 콘텐츠 삭제는 실행하지 않았어요.
- 적용 후 `posts.author_token`, `post_comments.author_token`, 쿠키 전용 `user_blocks`, 이력용 `retired_hmac_user_blocks`, `user_block_events`, 인덱스와 감사·불변 트리거 5개를 확인했어요. 새 테이블은 모두 0행이며 운영 테스트 차단·감사를 넣지 않았어요.
- 기존 요청 제한 5행의 적용 전후 값이 동일하고 사진 정리 큐 0행, 기존 신고 트리거 4개가 유지됨을 확인했어요. `PRAGMA foreign_key_check` 오류 0건, `PRAGMA quick_check` 결과 `ok`예요.
- 기존 운영 DB에 `d1_migrations`가 없어 이전처럼 수동 적용했어요. **운영에서 0003·0004나 전체 schema.sql을 재실행하지 마세요.**
- ADMIN_DB·R2·시크릿·Pages 설정을 변경하지 않았어요. 운영 배포 커밋은 조회 당시 `3614452`이며 코드 배포·PR·머지는 실행하지 않았어요. 새 차단 기능의 실제 활성화는 코드 머지·배포 후예요.

참고: [Pages middleware](https://developers.cloudflare.com/pages/functions/middleware/), [라우팅·Fail closed](https://developers.cloudflare.com/pages/functions/routing/), [D1 Sessions](https://developers.cloudflare.com/d1/worker-api/d1-database/).
