# 익명 쿠키 기반 공개 콘텐츠 비밀번호 입력 제한

기준은 codex/anonymous-identity-cookie의 d9f990a7672b29b2238259e94525553dd4b1c479다. 횟수·시간·추가 인증 정책은 유지하고 비밀번호 제한의 식별 기준을 IP/HMAC에서 검증된 익명 쿠키 ID로 교체한다. 실제 비밀번호의 4~32자 정책·기존 해시·관리자 인증은 변경하지 않는다.

## 적용 경로와 정책

- POST /api/posts/:id/verify, /api/posts/:id/resolve
- PUT·DELETE /api/posts/:id
- PUT·DELETE /api/posts/:postId/comments/:commentId

| 범위 | 기준 | 동작 |
| --- | --- | --- |
| 같은 쿠키 ID → 같은 글·댓글 | 첫 시도부터 10분간 10회 | 11번째부터 해당 창 종료까지 429 |
| 같은 쿠키 ID → 전체 글·댓글 | 첫 시도부터 1분간 60회 | 61번째부터 해당 창 종료까지 429 |
| 같은 쿠키 ID → 전체 글·댓글 | 첫 시도부터 10분간 60회 초과 | 비밀번호 계산 전 추가 Turnstile |
| 모든 쿠키 ID → 같은 글·댓글 | 첫 실패부터 10분간 실패 20회 이상 | 비밀번호 계산 전 추가 Turnstile |

성공·실패와 추가 인증 후 재요청을 모두 시도로 센다. 수정 전 verify와 실제 PUT도 각각 한 회다. 올바른 비밀번호나 Turnstile로 횟수를 초기화하지 않는다. 차단된 요청이 종료 시각을 연장하지 않고 카운터는 기존처럼 기준값+1에서 포화시킨다.

같은 학교 IP여도 쿠키가 다르면 독립적으로 집계한다. 같은 쿠키는 IP·닉네임·API 동작을 바꾸어도 같은 대상의 제한을 유지한다. 게시물·댓글·서로 다른 대상을 구분한다. 대상 전체 실패 집계는 새 쿠키에도 추가 인증을 요구할 수 있지만 IP를 공유한다는 이유로 다른 학생의 할당량을 차감하지 않는다.

공개 조회·새 글·새 댓글 생성은 비밀번호 횟수 제한의 대상이 아니며 기존 작성 Turnstile 정책을 유지한다. 후속 [이용자 차단](user-blocks.md)은 생성에도 쿠키를 요구하고 차단된 쿠키의 전체 사이트 접근을 거절한다. 신고는 별도의 [쿠키 기반 신고 정책](content-reports.md)을 사용하며 비밀번호 할당량을 공유하지 않는다. 관리자 로그인 인증은 변경하지 않는다.

## 쿠키 검증과 사전 거절

기존 cookie@1.1.1 발급 기반을 재사용한다. 운영의 __Host-jihs-anon 및 로컬 loopback HTTP의 jihs-anon-dev를 readAnonymousIdentity()로 검증한다. 형식·서명·만료·origin이 유효해야 서버 내부에서만 ID를 반환한다.

쿠키가 누락·위조·만료·중복되거나 다른 origin에서 발급되었으면 비밀번호 계산·제한 버킷 쓰기·콘텐츠 변경 전에 428 ANONYMOUS_ID_REQUIRED를 반환한다. 비밀번호 API는 쿠키를 새로 발급하거나 IP 공용 버킷·임의 ID로 대체하지 않는다. 제공된 Origin은 같은 origin이어야 하고 Sec-Fetch-Site가 있으면 same-origin이어야 한다. 출처 거절은 403 PASSWORD_ORIGIN_REJECTED다.

서명 검증에는 ANONYMOUS_ID_SECRET이 필요하다. HMAC은 쿠키 위변조 검증에 남지만 **비밀번호 제한 키 생성에는 HMAC·IP를 사용하지 않는다.** PASSWORD_PEPPER는 실제 비밀번호 해시 검증에 계속 필요하다. 설정·제한 저장소 오류는 503 PASSWORD_CHECK_UNAVAILABLE로 중단한다.

갱신된 쿠키도 같은 ID를 유지하므로 할당량이 초기화되지 않는다. 쿠키 삭제·다른 브라우저·시크릿 창은 새 ID를 만들 수 있다. 물리적 기기나 학생별 절대 제한은 아니며 쿠키 재발급 방어·계정 인증 추가는 이번 범위 밖이다.

## 저장과 구 HMAC 제한 폐기

기존 콘텐츠 D1의 rate_limits(key, count, reset_at)와 로컬 메모리를 사용한다. 새 접두사는 public-password:cookie:v1:이다. 버전·용도·검증된 쿠키 ID·대상 종류·소문자 대상 ID를 JSON 배열로 인코딩해 **키 없는 SHA-256**으로 pair/browser/burst 키를 만든다. 전체 failure 키는 대상별이며 쿠키 ID를 포함하지 않는다. 원본 쿠키 ID·서명 토큰·IP·비밀번호·Turnstile 토큰은 제한 기록에 저장하지 않는다.

비밀번호 경로는 구 public-password:v1: 키를 읽거나 갱신하지 않는다. 구 IP 카운터를 새 쿠키 카운터로 이전하지 않으므로 전환 시 새 창으로 시작한다. D1의 primary 세션과 원자적 batch 예약으로 동시 요청 중 허용된 수만 비밀번호 계산에 진입한다. 실패도 원자적으로 누적한다.

만료된 새 버킷과 구 HMAC 비밀번호 버킷은 두 접두사 범위에서 요청당 합계 최대 100개씩 정리한다. 활성 구 버킷은 TTL이 끝난 뒤 정리하고, 그동안에도 새 판정에는 사용하지 않는다. report:*·관리자 제한과 content_reports는 건드리지 않는다. 새 테이블·SQL 마이그레이션이나 운영 DB 수동 삭제는 필요 없다.

신고의 쿠키 전환까지 완료하여 구 HMAC 호환 함수 passwordAttemptKeys()를 제거했다. checkContentPassword()는 cookiePasswordAttemptKeys()만 사용한다. 쿠키 서명의 HMAC과 실제 비밀번호 해시는 유지한다.

## 브라우저와 추가 인증

공통 API 모듈은 비밀번호 요청 전에 ensureAnonymousIdentity()로 발급·재전송 확인을 마친다. 쿠키가 차단되면 기존 오류 영역에 안내하고 비밀번호 요청을 보내지 않는다. 신고도 같은 쿠키 준비를 사용하며 읽기·생성은 기다리지 않는다. fetch의 credentials는 same-origin이며 JavaScript가 쿠키 값을 읽거나 본문에 ID를 넣지 않는다.

준비 후 쿠키가 사라져 428이 오면 쿠키를 다시 준비하고 원래 메서드·본문으로 최대 한 번 재시도한다. 428은 변경 전 응답이므로 처리된 삭제·수정을 중복 실행하지 않는다. 반복 428은 오류로 반환한다. 기존 403 PASSWORD_CHALLENGE_REQUIRED의 Turnstile 재시도도 별도로 최대 한 번이며 두 상한을 독립적으로 유지한다.

password_check의 action·호스트·성공·단일 사용 토큰을 검증하고 기존 post_update/comment_update 토큰을 재사용하지 않는다. Turnstile의 기존 optional remoteip 전달은 유지하되 비밀번호 할당량 식별에는 사용하지 않는다. 429의 PASSWORD_RATE_LIMITED·Retry-After·retryAfter·한국어 안내 및 응답의 no-store·nosniff를 유지한다.

## 로컬·배포·검증

Node JSON 서버도 같은 서명 검증과 쿠키 기준 정책을 사용한다. 비밀번호 제한에 소켓 IP를 사용하지 않고 개발 쿠키를 ANONYMOUS_ID_SECRET으로 검증한다. 키가 없으면 비밀번호 확인은 503이고 공개 조회는 가능하다. 신고도 같은 쿠키를 별도의 제한 메모리로 집계한다. 개발용 제한 메모리의 10,000개 키 상한과 재시작 시 초기화는 유지하며 운영은 D1을 사용한다.

배포 전 익명 쿠키 기반에서 이미 요구한 ANONYMOUS_ID_SECRET 설정을 확인하고 인스턴스·재배포 간 같은 값을 유지한다. 이 키나 PASSWORD_PEPPER를 제한 초기화 목적으로 바꾸지 않는다. 이번 작업은 같은 브랜치의 커밋·푸시까지이며 PR·머지·운영 배포·시크릿 변경·운영 데이터 수정을 하지 않는다.

같은 IP의 다른 쿠키, 같은 쿠키의 IP 변경, 경로별 공유 할당량, 기존 4자 비밀번호, 동시 요청의 정확한 허용 수, 갱신 후 제한 유지, 위조·누락·만료 쿠키의 사전 거절, 구 HMAC 버킷 미사용·만료 정리, 추가 인증·저장 실패, 브라우저 준비·제한된 재시도와 로컬 HTTP를 검증한다. 기존 신고·관리자 회귀 테스트를 유지한다.

비밀번호 전환 시 npm test는 전체 136개, 후속 신고 전환 후 144개가 통과했다. 비밀번호 전환 당시 Wrangler 4.152.0 Pages Functions 빌드 후 생성 번들을 Node와 SQLite D1 어댑터로 실행해 쿠키 발급·누락 거절·10회 제한·공용 IP 독립성·IP 변경 후 제한 유지를 확인했다. 운영 배포나 네이티브 workerd 검증을 수행한 것은 아니다.

참고: [D1 batch·Sessions API](https://developers.cloudflare.com/d1/worker-api/d1-database/), [익명 쿠키 설정](anonymous-identity.md).
