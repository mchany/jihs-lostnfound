# 관리자 활동 로그

## 화면과 기록

관리자 화면의 활동 로그 탭은 읽기 전용이에요. 모든 활동/게시물·댓글 관리/로그인·로그아웃 필터, 새로고침, 20개씩 더 보기를 제공해요. 시각은 한국 시간(KST)으로 초까지 표시해요.

표시 형식은 다음과 같아요.

```text
<시간> 관리자 <ID>가 게시물 <작업 당시 제목> (<UUID>)를 숨겼습니다.
<시간> 관리자 <ID>가 댓글 <작업 당시 내용> (<UUID>)를 삭제했습니다.
<시간> 관리자 <ID>가 게시물 <작업 당시 제목> (<UUID>)를 복구했습니다.
<시간> 관리자 <ID>가 로그인했습니다.
<시간> 관리자 <ID>가 로그아웃했습니다.
<시간> 관리자 <ID>가 로그아웃했습니다. (세션 만료)
```

긴급 삭제에는 긴급 삭제 표시가 붙어요. 제목·댓글 내용은 변경 전 행에서 읽고 감사 의도에 먼저 보관해 삭제 후에도 남아요. 사용자 텍스트는 textContent로 표시하고 줄바꿈·긴 UUID도 모바일 화면 안에서 줄을 바꿔요. 게시물 삭제에 따른 댓글 CASCADE는 게시물 삭제 이벤트 한 건에 포함돼요. 댓글을 직접 삭제한 경우에는 해당 댓글 내용과 UUID를 기록해요.

성공한 ID 로그인과 등록 완료 후 세션 발급은 로그인으로 기록해요. 등록 시작의 토큰 확인과 실패한 로그인은 성공 로그인이 아니므로 이 화면에 포함하지 않아요. 원래 실패 감사는 보존돼요. 로그아웃 버튼의 서버 요청과 서버에서 발급한 세션의 자동 만료를 구분해 기록해요. 브라우저 종료·저장소 삭제 자체를 로그아웃했다고 추정하지 않아요.

### 세션 만료

새 코드가 발급하는 세션은 ADMIN_DB의 `admin_session_expiries`에 무작위 세션 식별자(jti), 별도 무작위 로그 ID, 발급 당시 관리자 ID, 만료 시각만 저장해요. 서명 토큰·비밀번호·OTP·IP는 저장하지 않고 세션 식별자는 API 응답에 노출하지 않아요. 등록 완료·ID 로그인·기존 토큰 로그인 모두 적용하며, 저장 실패 시 세션 토큰을 응답하지 않아요.

인증된 관리자가 활동 로그를 조회할 때 만료된 세션을 서버에서 정산해요. 만료된 브라우저가 요청을 보내지 않거나 닫혀 있어도 기록하며, 표시 시각은 조회 시각 대신 실제 만료 시각이에요. 정산과 대기 행 정리는 같은 D1 batch 트랜잭션에서 수행하므로 동시 조회·새로고침에도 세션당 한 번만 기록돼요. 최종 활동 로그의 기존 수정·삭제 방지 트리거는 유지해요. 정상 로그아웃은 대기 행도 함께 제거하고 만료 기록에서 제외해요. 기록 실패 시 대기 행은 남아 다음 조회에서 재시도해요.

이 방식은 예약 작업이 아니므로 만료 순간에 DB 쓰기가 일어나지는 않아요. 다음 유효한 관리자 로그 조회 때 저장돼요. 로그인·로그아웃 필터에도 포함되며 만료 후에는 기존처럼 401로 거부해요. 배포 전에 발급한 세션은 발급 정보가 없으므로 소급 기록하지 않아요. 브라우저 종료·다른 사유의 401·계정 비활성화를 세션 만료로 기록하지 않아요. 서명 키를 교체해도 이미 저장된 발급 정보는 예정된 만료 시각에 만료로 정산되며, 키 교체 시각의 로그아웃을 뜻하지 않아요.

#### 배포 전 필수 마이그레이션 (이번 변경에서는 원격 미실행)

`cloudflare/admin/migrations/0004_admin_session_expiry.sql`을 **코드 배포 전에 ADMIN_DB에 한 번** 적용해야 해요. 콘텐츠 DB의 같은 번호 마이그레이션과는 별개예요. 기존 0001~0003이나 전체 schema.sql을 재실행하지 않아요. 새 테이블이 없으면 관리자 API는 503으로 닫히며 공개 API에는 영향을 주지 않아요.

```sql
CREATE TABLE admin_session_expiries (
  session_id TEXT PRIMARY KEY NOT NULL,
  event_id TEXT NOT NULL UNIQUE,
  actor_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX admin_session_expiries_time_idx ON admin_session_expiries (expires_at);
```

운영자가 SQL과 기존 스키마를 확인하고 원격 쓰기를 승인한 뒤 적용하는 명령이에요. 이번 브랜치 작업은 원격 적용·Production 배포를 하지 않아요.

```sh
npx wrangler d1 execute ADMIN_DB --env production --remote --file cloudflare/admin/migrations/0004_admin_session_expiry.sql
```

추가 시크릿·환경변수·의존성은 없어요. 기존 값을 유지하고 조회·재생성하지 않아요. 롤백은 이전 코드로 되돌리고 새 테이블·기존 로그를 보존하는 방법을 사용해요. 로그 삭제나 DROP은 필요 없어요. 이전 코드에서는 만료 정산이 중단돼요. 코드 롤백·원격 DB 변경·Production 배포는 각각 운영 절차와 승인이 필요해요.

## 수정·삭제 차단

- GET /api/admin/logs만 제공하고 POST·PUT·PATCH·DELETE는 405예요. 인증과 변경 요청 출처 검사·Access·제한은 기존과 같아요.
- 화면에 로그 수정·삭제 버튼이나 입력 폼이 없어요.
- admin_audit_events의 UPDATE·DELETE를 DB 트리거로 거부해요. 같은 ID의 INSERT/REPLACE/UPSERT도 BEFORE INSERT에서 거부하므로 SQLite의 recursive_triggers 설정에 기대지 않아요.
- 원본 admin_actions도 DELETE·REPLACE와 메타데이터 변경을 거부해요. 서버는 pending 상태만 ok/failed로 한 번 완료할 수 있고, 완료한 감사는 바꿀 수 없어요.
- 성공 완료 트리거가 별도 활동 로그를 추가해요. 화면에 보이는 완료 로그를 나중에 고치는 경로는 없어요.
- Cloudflare 계정의 최상위 운영자가 트리거·테이블을 제거하는 DDL 권한까지 앱이 막을 수는 없어요. 이 구현은 관리자 UI/API와 일반 DB DML에 대한 변경 차단이며 외부의 변조 방지 저장소라고 주장하지 않아요.

## 저장·실패 처리

기존 admin_actions에 target_text를 추가하고 ADMIN_DB에 admin_audit_events와 admin_session_revocations를 추가해요. 공개 DB/R2·Cron Worker는 변경하지 않아요. 시크릿·OTP·토큰 원문·비밀번호 파생값·IP를 로그에 기록하지 않아요.

숨김·복구·삭제는 먼저 pending 의도를 보관해요. 실패하면 콘텐츠를 바꾸지 않아요. 콘텐츠 변경 뒤 완료 상태와 활동 로그 추가는 ADMIN_DB 안에서 원자적으로 처리해요. 두 DB를 묶는 트랜잭션은 없어서 최종 기록에 실패하면 콘텐츠는 바뀐 채 pending이 남을 수 있어요. 거짓 완료 로그를 만들지 않고 화면에 완료 확인이 필요한 작업 수를 표시해요. 운영자가 DB 상태를 확인하는 별도 절차가 필요하며 화면에서 기록을 수정할 수 없어요.

로그아웃은 해당 세션의 무작위 식별자와 만료 시각을 차단 테이블에 기록하고 같은 트랜잭션으로 활동 로그를 추가해요. 이후 그 세션을 재사용하면 401이에요. 다른 세션은 유지해요. 차단 테이블에는 서명 토큰 원문을 저장하지 않아요. 만료된 차단 상태의 정리 작업은 이번 범위에 없어요.

네트워크/서버 오류로 로그아웃을 확인하지 못해도 브라우저 세션은 지우며 서버 기록 여부가 불명확하다는 안내를 보여줘요. 이때 기존 서명 세션은 원래 15분 만료까지 유효할 수 있어요.

## 기존 데이터·마이그레이션

파일은 cloudflare/admin/migrations/0003_admin_activity_logs.sql이에요. SQL 전문을 검토하고 원격 쓰기 승인을 받은 뒤 **ADMIN_DB에만**, 코드 배포 전에 한 번 적용해요. 기존 0001·0002와 최신 schema.sql을 재실행하지 않아요. 이 프로젝트 운영 ADMIN_DB에는 2026-10-25 사용자 승인 후 적용했으며, 기존 감사·계정·OTP·제한과 공개 게시물·댓글 보존을 확인했어요. **해당 운영 DB에는 0003을 다시 실행하지 않아요.** 새 화면의 Production 반영은 별도 PR 머지·배포 단계예요.

```sh
npx wrangler d1 execute ADMIN_DB --env production --remote --file cloudflare/admin/migrations/0003_admin_activity_logs.sql
```

이 SQL은 새 컬럼·테이블·인덱스·트리거를 추가하고 기존 성공 감사에서 완료 이벤트를 복사해요. 기존 계정·OTP·세션 서명 키·제한·감사 행을 삭제하거나 초기화하지 않아요. 과거에 보관하지 않은 제목·댓글 내용은 복원할 수 없으므로 NULL로 두고 화면에서 기록 없음으로 표시해요. 신규 설치용 admin/schema.sql에도 같은 구조가 들어 있어요.

적용 직전에 기존 행 수·OTP 상태·스키마·Time Travel 북마크를 읽고, 적용 뒤 보존 여부와 새 로그 수를 확인해요. 공개 DB/R2를 테스트 데이터로 변경하지 않아요. 새 구조가 없거나 보호 트리거가 없으면 관리자 API는 503으로 닫혀요.

롤백은 로그를 보존하는 코드 롤백을 우선해요. 로그 삭제용 DROP/DELETE SQL은 제공하거나 자동 실행하지 않아요. 이전 코드는 새 로그아웃 차단 상태를 검사하지 않으므로 코드 롤백이 필요하면 기존 세션 만료까지 기다리거나 운영자가 승인된 절차로 ADMIN_SESSION_SECRET을 교체해요. 새 구조와 기존 계정·OTP 상태는 남겨요. Production 코드 롤백 자체도 별도 승인이 필요해요.

## API

| 경로 | 동작 |
| --- | --- |
| GET /api/admin/logs?category=all\|content\|auth&limit=&cursor= | 기본 20개·최대 50개. created_at/id 내림차순 커서. logs·nextCursor·unconfirmedCount 반환 |
| POST /api/admin/logout | 현재 세션 차단과 로그아웃 기록. 일반 관리자 세션과 같은 출처 필수 |

응답은 명시한 로그 컬럼만 포함하고 no-store이며 CORS 헤더가 없어요. 세션 식별자·비밀번호 컬럼·토큰·등록 권한을 반환하지 않아요.

## 환경변수와 배포

새 시크릿·환경변수·바인딩·npm 의존성은 필요 없어요. 기존 ADMIN_PASSWORD_PEPPER·ADMIN_SESSION_SECRET·ADMIN_TOKEN·ADMIN_TOTP_SECRET과 개인별 ADMIN_TOKEN_접미사·ADMIN_TOTP_SECRET_접미사를 유지해요. 값은 조회·출력·변경하지 않아요.

Cloudflare → Workers & Pages → jihs-lostnfound → Settings → Variables and Secrets → Production에서 기존 이름이 암호화된 Secret으로 있는지만 확인해요. 값을 다시 만들거나 덮어쓰지 않아요. Preview에는 관리자 시크릿이나 ADMIN_DB를 추가하지 않아요. 설정 변경을 했다면 새 Production 배포에 반영해야 해요.

승인 후 DB 적용·작업 브랜치 푸시·Preview GET/HEAD 확인을 진행해요. PR 생성·머지는 사용자가 하고 Production 배포 전에는 DB 적용 완료를 확인해요. 실제 관리자 로그인/로그아웃 확인에는 운영자가 직접 자격 증명을 입력해요. 계정 값을 에이전트에게 보내지 않아요.

## 후속 이용자 차단

[쿠키 기반 이용자 차단·해제](user-blocks.md)의 불변 이력은 콘텐츠 DB의 `user_block_events`에 저장해요. 모든 활동·콘텐츠 필터는 이 이력과 기존 ADMIN_DB 이벤트를 시간·ID 순으로 합쳐 조회하고, 인증 필터는 ADMIN_DB만 조회해요. 차단 기간·만료(KST)·대상 닉네임·관리자 ID를 표시하며 식별 해시나 쿠키는 반환하지 않아요. 해제 이벤트는 기존 테이블의 `duration = 'unblocked'`를 `eventType = 'unblock'`으로 반환해 **차단을 해제했습니다**로 표시해요. 해제와 감사 추가는 같은 트랜잭션으로 커밋하고 기존 차단 이력은 남겨요. 구 HMAC 차단 이벤트도 기록으로 보존하되 활성 차단으로 승계하지 않아요.
