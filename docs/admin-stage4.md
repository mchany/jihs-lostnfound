# 4단계: 관리자 저장소 분리

2026-10-25 작업 기록이에요. 1~3단계가 있는 로컬 저장소에서 저장소 분리만 구현했어요. UI, 공개 API, 사진 캐시 정책, JSON 로컬 서버와 Cron Worker는 변경하지 않았어요. 사용자의 '생성.' 승인으로 새 관리자 D1을 생성하고, 이후 '남은 작업 모두 승인할테니 진행해' 승인으로 4단계의 두 원격 마이그레이션을 적용했어요. 푸시·배포는 5단계로 남겨 두었어요.

## 사전 점검과 케이스 분류

관리자 인증·세션·조작·사진 API, 관리자 HTML/JS/CSS, `_headers`, TOTP 설정 스크립트와 기존 마이그레이션·롤백 파일을 확인했어요. `git grep`으로 확인한 기존 저장 위치와 변경 계획은 코드 수정 전에 보고했어요.

| 기존 사용 위치 | 이전 저장소 | 이번 변경 |
| --- | --- | --- |
| `admin.js`: TOTP singleton, 로그인 성공/실패 감사 | `env.DB` | `env.ADMIN_DB` |
| `admin.js`: 로그인 잠금·일반 관리자 제한 | `env.DB.rate_limits` | `env.ADMIN_DB.admin_rate_limits` |
| `admin-moderation.js`: 숨김·복구·삭제 감사 | 게시물 변경과 같은 `DB.batch` | 별도 `ADMIN_DB`에 순서를 지켜 기록 |
| 목록·상세·댓글·숨김 상태 | `env.DB` | 동일 |
| 공개 API·공개 사진 | `env.DB`, `env.IMAGES` | 동일, `ADMIN_DB` 참조 없음 |

관리자 제한의 키 접두사는 `admin:request:`, `admin:login:ip:`, `admin:login:global:failures`, `admin:login:global:lock`으로 유지했어요. 원문 IP는 저장하지 않고 기존 HMAC 해시를 써요. 공용 `rate_limits` 테이블 정의를 보존했으며 관리자 코드는 더 이상 이 테이블을 사용하지 않아요.

목록·상세의 **게시물 조회 쿼리**는 `DB`만 읽어요. 모든 관리자 라우트가 공유하는 인증·일반 요청 제한은 요구된 보안 동작을 유지하기 위해 `ADMIN_DB`를 사용해요.

원격은 **케이스 B(관리자 스키마 미적용)**예요. 초기 점검 16:44 KST, 마지막 읽기 확인 16:57:44 KST 기준이에요.

| 원격 대상 | 확인 결과 |
| --- | --- |
| 기존 DB | `jungil-lost-and-found`, ID `eb818f90-3064-4032-ab45-d73d87849120` |
| `posts`, `post_comments` | 각각 2행, 처음과 마지막 동일 |
| 두 테이블의 `hidden`, `hidden_at` | 모두 없음 |
| `admin_actions`, `admin_totp_state`, `rate_limits` | 모두 없음; 행 수와 `last_step`은 해당 없음 |
| 새 `jihs-lostnfound-admin` | 없음 |
| Production 바인딩 | `DB`, `IMAGES` |
| Preview 바인딩 | 없음 |
| 관리자 시크릿 3개 이름 | Production·Preview 모두 미등록 |

사용자 게시물 내용과 시크릿 값은 가져오지 않았어요. 관리자 데이터가 없어 복사 대상·이관 시각·이관된 `last_step`도 없어요. 원본 정리는 수행하지 않았어요.

## 구현과 감사 순서

`getAdminConfig`는 `ADMIN_DB`가 없으면 503으로 닫혀요. 로그인·세션 검증 경로는 게시물 DB를 조회하지 않아요. TOTP step 소비와 로그인 성공 감사는 같은 `ADMIN_DB` 안의 원자적 배치를 그대로 사용해요. 로그인 잠금·요청 제한도 별도 DB의 `admin_rate_limits`로 옮겼어요.

두 DB 사이에는 트랜잭션이 없어요.

- 숨김·복구: `DB` 변경 성공 → `ADMIN_DB` 감사. 감사 실패는 비밀 정보가 없는 오류를 기록하고 변경 요청은 200으로 끝나요.
- 영구 삭제: `ADMIN_DB`에 `pending` 감사 확정 → `DB` 삭제 → 감사 `ok`. 감사 삽입 실패는 삭제와 R2 호출 전에 500으로 중단해요. 게시물 DB 삭제 실패는 `failed`를 기록하고 기존 오류를 반환해요.
- 게시물 삭제 이후 댓글 CASCADE와 R2 삭제 순서는 유지해요. R2 실패는 기존처럼 안전한 로그와 성공 응답을 남겨요.
- 삭제 후 감사 상태 갱신 자체가 실패하면 `pending`이 남을 수 있어요. 이미 삭제한 데이터를 되돌린 것으로 취급하지 않으며 성공 응답을 유지해요. 운영자가 게시물 존재 여부와 로그를 대조해야 해요. 프로세스가 두 DB 작업 사이에 중단되는 경우도 같은 한계가 있어요.

`admin_actions`의 `status`는 `pending`, `ok`, `failed`를 허용하며 기본값은 `ok`예요. 감사에는 기존 허용 작업·대상 ID·시각과 상태만 저장해요.

## 변경 파일

| 파일 | 변경 |
| --- | --- |
| `functions/_shared/admin.js` | `ADMIN_DB` 필수 검사, 인증·제한 저장소 변경, 감사 생성 ID 반환·상태 갱신 헬퍼 |
| `functions/_shared/admin-moderation.js` | 게시물 쓰기와 별도 감사 쓰기의 실행·실패 순서 |
| `cloudflare/admin/schema.sql` | 관리자 전용 세 테이블, 초기 TOTP 행·감사 시각 인덱스 |
| `cloudflare/admin/migrations/0001_admin_storage.sql` | 새 관리자 DB의 독립적인 0001 |
| `cloudflare/admin/rollbacks/0001_admin_storage.sql` | 이번에 만든 관리자 테이블만 제거하는 별도 승인용 롤백 |
| `cloudflare/schema.sql` | 신규 게시물 DB에서 관리자 테이블 제외, 공용 제한 테이블 보존 |
| `cloudflare/migrations/0001_admin_security.sql` | 케이스 B의 미적용 파일에서 관리자 테이블 부분만 분리; 숨김 컬럼·인덱스와 공용 제한 테이블 유지 |
| `cloudflare/rollbacks/0001_admin_security.sql` | 새 숨김 컬럼·인덱스만 제거, 공용 제한 테이블 보존 |
| `tests/d1.mjs` | 별도 SQLite 관리자 DB 픽스처 |
| `tests/admin.test.mjs` | 인증·제한 격리, 마이그레이션·롤백 검증 |
| `tests/admin-moderation.test.mjs` | 두 DB 분리, 누락 바인딩, 감사 실패와 상태 전환 검증 |
| `README.md`, `docs/admin-stage4.md` | 분리된 설정·적용·복구·검증 및 미완료 항목 |
| `wrangler.toml` | 생성된 실제 ID로 Production 전용 `ADMIN_DB` 추가, 기존 `DB`·`IMAGES` 보존 |

새 DB 생성 후 루트 `wrangler.toml`에 실제 ID를 반영했어요. `env.production`의 D1 목록에는 기존 `DB`와 새 `ADMIN_DB`, R2 목록에는 기존 `IMAGES`를 함께 명시했어요. 최상위의 공개 DB/R2는 그대로이고 `ADMIN_DB`는 최상위·Preview에 없어요. 시크릿이나 변수 값은 설정에 넣지 않았어요. 원격 Pages 바인딩 설정을 수정하거나 배포한 것은 아니에요. 로컬 JSON 서버는 기존처럼 관리자 API 미지원이라 파일 상태 저장을 추가하지 않았어요. 의존성·lockfile도 바꾸지 않았어요.

`npm audit --json` 결과 알려진 취약점은 0건이에요. 프로젝트 런타임 패키지는 기존 정확 고정 버전 그대로예요.

## 로컬 검증

`npm test`: **40개 모두 통과**했어요. 각각 별도 SQLite 인스턴스에 게시물·관리자 스키마를 적용했으며, 테스트 데이터만 사용했어요. RFC 테스트 벡터는 테스트 코드에만 있고 설정 스크립트는 실행하지 않았어요. `.dev.vars`는 ignore 확인 후에도 만들지 않았어요.

확인 범위는 공개 게시물·댓글 CRUD, 비밀번호·Turnstile 오류 계약, 사진·숨김 보호, 관리자 세션·TOTP 재사용·잠금·일반 제한, 7일 삭제 규칙, 감사의 선행 `pending` 및 `ok/failed`, 감사 삽입 실패 시 삭제·R2 중단, 최종 상태 쓰기 실패, 별도 DB 격리, ADMIN_DB 누락 시 관리자 전체 503과 공개 API 정상 동작이에요. 공개용 `rate_limits`의 별도 행이 인증 후에도 유지됨을 확인했어요.

`git grep`에서 공개 메인 핸들러와 `functions/uploads/`의 `ADMIN_DB` 참조는 0건이고, 인증 모듈의 `env.DB`도 0건이에요. UI·공개 API·Worker·로컬 서버 파일의 diff는 없어요.

Wrangler 4.152.0의 `pages functions build functions --outdir work/stage4-functions-build --compatibility-date 2026-10-16`도 `Compiled Worker successfully`로 통과했어요. 로컬 번들 성공이며 Pages 원격 빌드의 의존성 설치 단계 확인은 아니에요.

Wrangler 4.152.0과 4.45.0으로 별도 로컬 DB 두 개를 지정하고 `d1 execute DB --local`을 시도했지만 두 버전 모두 Windows `workerd`가 `0xc0000005` 오류로 시작하지 못했어요. 첫 로컬 DB 초기화에서 중단했으므로 **Wrangler를 통한 양쪽 `--local` 마이그레이션 성공 및 `pages dev` 실제 실행은 미검증**이에요. SQLite 테스트 결과를 이 검증 대신 통과로 표시하지 않았어요. 임시 CLI는 프로젝트 의존성에 추가하지 않았어요.

재시도할 때는 원격 ID를 쓰지 않는 별도 로컬 설정에 두 D1 바인딩을 만들고, `DB.migrations_dir`은 `cloudflare/migrations`, `ADMIN_DB.migrations_dir`은 `cloudflare/admin/migrations`로 지정해요(경로는 설정 파일 기준). 로컬 DB는 운영 스키마의 숨김 컬럼 추가 전 상태에서 시작해야 해요. 이미 최종 스키마를 넣은 DB에 ALTER 마이그레이션을 중복 적용하지 마세요.

```sh
npx wrangler d1 migrations apply DB --local --config work/wrangler-stage4-local.toml --persist-to work/stage4-local-state
npx wrangler d1 migrations apply ADMIN_DB --local --config work/wrangler-stage4-local.toml --persist-to work/stage4-local-state
npx wrangler pages dev . --config work/wrangler-stage4-local.toml --persist-to work/stage4-local-state
```

이 작업 폴더의 임시 설정과 실행 로그는 ignore된 `work/`에 있어요. 실제 운영 인증 값 없이 실행하고, 로컬 RFC 코드를 설정·로그에 출력하지 않아요.

## 백업과 원격 승인 순서

Time Travel 복원 지점을 읽기 전용으로 확보했어요. 마지막 확인은 2026-10-25 16:57:44 KST이며 bookmark는 아래와 같아요.

```text
000000c4-00000000-0000510f-11f82e867823a86f1db8064b86b3a534
```

복원 방법은 다음과 같아요. **실행하지 않았어요.** 복원은 기존 DB 전체를 덮어쓰므로 별도 승인과 서비스 중단·변경분 검토가 필요해요. 실제 원격 쓰기 직전에는 새 복원 지점을 다시 확보해요. 보존 기간은 요금제에 따라 7일 또는 30일이므로 영구 백업으로 취급하지 않아요. [공식 Time Travel 문서](https://developers.cloudflare.com/d1/reference/time-travel/).

```sh
npx wrangler d1 time-travel restore jungil-lost-and-found --bookmark 000000c4-00000000-0000510f-11f82e867823a86f1db8064b86b3a534
```

원래 각 원격 쓰기마다 승인받기로 한 순서는 아래와 같아요. DB 생성은 별도 승인받았고, 이후 사용자가 남은 4단계 작업을 모두 승인해 두 마이그레이션을 추가 승인 요청 없이 순서대로 실행했어요. 롤백·원본 정리는 필요하지 않아 실행하지 않았어요.

1. 생성만 승인 요청: 새 D1 이름 `jihs-lostnfound-admin`, 위치 힌트 `apac`. 위치는 보장이 아닌 힌트예요. jurisdiction·읽기 복제 설정은 별도 변경하지 않아요. 생성 API 입력은 `{ "name": "jihs-lostnfound-admin", "primary_location_hint": "apac" }`예요. 생성 후 실제 ID를 보고해요. 생성 취소를 위한 DB 삭제는 이번 작업에서 하지 않아요.
2. 실제 ID를 받은 뒤 루트 설정에 Production 전용 `ADMIN_DB`를 추가해요. 공식 Pages 환경 설정에 맞춰 Production에 기존 `DB`와 `IMAGES`도 함께 명시하고, 최상위 공개 설정은 보존해요. 원격 Preview에는 현재 DB/R2가 없지만 루트의 기존 공개 DB/R2는 배포 시 Preview에도 적용될 수 있어요. 이번 단계에서 그 공개 구성을 바꾸지 않아요. 어느 경우든 Preview에 `ADMIN_DB`·관리자 시크릿은 넣지 않아요.
3. 관리자 마이그레이션 전문과 롤백을 다시 제시하고 승인 후 `--remote`로 적용해요. 실제 설정 후 명령은 `npx wrangler d1 execute ADMIN_DB --env production --remote --file cloudflare/admin/migrations/0001_admin_storage.sql`이에요. 세 테이블과 초기 TOTP 행을 확인해요.
4. 게시물 DB 숨김 컬럼 SQL·롤백을 다시 제시하고 별도 승인 후 적용해요. `npx wrangler d1 execute DB --env production --remote --file cloudflare/migrations/0001_admin_security.sql`을 사용하고 전후 행 수를 비교해요.
5. 케이스 B여서 기존 관리자 데이터 이관·정리 대상은 없어요. 관리자 시크릿 세 개는 운영자가 직접 Production에 등록해요. 이번 점검은 이름의 등록 여부만 확인했어요.
6. 푸시·배포, 실제 Production/Preview 검증, 빌드에서 의존성 설치 단계 확인과 배포 직전 재점검은 5단계예요. 이번 단계에서 하지 않아요.

Pages의 환경별 비상속 설정을 재정의할 때는 [공식 Pages 구성 문서](https://developers.cloudflare.com/pages/functions/wrangler-configuration/)에 따라 기존 D1·R2 등 설정을 함께 유지해야 해요. 실제 Secret·Access 변수 값은 설정 파일에 넣지 않아요. `PASSWORD_PEPPER`·Turnstile 값은 조회·교체하지 않아요.

## 남은 한계와 미검증

### 생성 승인 후 수행 결과

- 사용자 승인: '생성.' (새 DB 생성만 승인).
- 생성 시각: 2026-10-25 17:03:39 KST.
- DB 이름: `jihs-lostnfound-admin`.
- 실제 ID: `0e1308ea-e90e-4273-975a-d44b7f5a8c23`.
- 요청 위치 힌트·실제 생성 지역: APAC. jurisdiction 미지정, 읽기 복제 기본값 disabled.
- 직전 기존 DB 복원 지점(17:03:31 KST): `000000c5-00000000-0000510f-b5d2a45b26d9d3626dc850067d226614`. 위 복원 명령의 bookmark 자리에 이 값을 사용할 수 있어요. 복원은 실행하지 않았어요.
- 생성 후 읽기 확인(17:04:17 KST): 관리자 테이블 세 개는 아직 없음. 기존 `posts`, `post_comments`는 각각 2행으로 유지.
- 생성 직후까지 수행한 원격 쓰기는 새 DB 생성 한 번이었어요. 이후 마이그레이션 적용은 아래에 별도로 기록했어요. Pages 설정 변경·푸시·배포는 없어요.
- Wrangler 4.152.0의 설정 파서로 local·Production·Preview 구성을 각각 확인했어요. Production은 `DB`·`ADMIN_DB`와 `IMAGES`, local·Preview는 기존 `DB`와 `IMAGES`로 해석되며 파일에 변수 값은 없어요. 배포 환경의 실제 적용 확인은 아니에요.

### 남은 작업 승인 후 원격 적용 결과

Wrangler CLI 4.152.0의 `whoami` 결과 로그인 정보가 없었어요. 새 CLI 인증 값이나 계정을 만들지 않고, 사용자가 요청한 연결된 Cloudflare 확장으로 승인된 SQL 파일 전문을 원격 D1 API에 실행했어요. 이는 로컬 SQLite 실행이 아닌 실제 운영 D1 적용이에요. `--remote` CLI를 실행했다고 보고하지 않아요. 파일 직접 실행 방식이며 별도 `d1_migrations` 이력 테이블은 추가하지 않았어요. **이 운영 DB에는 두 0001 파일을 다시 실행하지 마세요.**

| 원격 작업 | 적용 시각 (KST) | 확인 |
| --- | --- | --- |
| `ADMIN_DB`: `cloudflare/admin/migrations/0001_admin_storage.sql` | 2026-10-25 17:09:27 | SQL 문 5개 성공; 세 테이블·감사 시각 인덱스·status 기본값 `ok` 확인 |
| 기존 `DB`: `cloudflare/migrations/0001_admin_security.sql` | 2026-10-25 17:09:53 | SQL 문 6개 성공; 두 테이블의 숨김 컬럼·게시물 숨김 인덱스 확인 |
| 최종 읽기 검증 | 2026-10-25 17:10:16 | 아래 상태 확인 |

- `ADMIN_DB`: `admin_actions` 0행, `admin_rate_limits` 0행, `admin_totp_state`는 `(id=1, last_step=0)` 한 행이에요.
- 기존 `DB`: `posts` 2행, `post_comments` 2행으로 작업 전후 같아요. 기존 행의 `hidden`은 모두 0, `hidden_at`은 모두 NULL이에요. 공용 `rate_limits`는 0행이고 관리자 테이블 세 개는 없어요. `PRAGMA foreign_key_check` 위반은 0건이에요.
- 기존 사용자 행에 직접 UPDATE·DELETE하지 않았고 원격 테스트 게시물도 만들지 않았어요. 사용자 데이터 이관·원본 정리·롤백·R2 변경은 없어요. 케이스 B여서 복사한 관리자 데이터나 이관 step은 없으며, 새 DB의 초기 step 0만 있어요.
- 실제 수행한 원격 쓰기는 새 DB 생성과 위 두 SQL 파일 적용이에요. Pages 대시보드 바인딩 변경, 시크릿 생성·등록, 푸시·배포는 하지 않았어요.
- Production과 Preview의 관리자 시크릿 이름은 모두 미등록이에요. 값은 조회하지 않았어요. 운영자는 `ADMIN_TOKEN`, `ADMIN_SESSION_SECRET`, `ADMIN_TOTP_SECRET`을 직접 Production에 등록해야 해요. Preview에는 등록하지 않아요.

원격 적용 전 Time Travel 복원 지점을 다시 확보했어요. 아래 복원 명령은 **실행하지 않았으며**, 기존 DB 전체를 덮어쓰는 복구가 정말 필요한 경우에만 별도 검토·승인 후 사용해요.

```sh
# 기존 DB: 숨김 컬럼 마이그레이션 직전 17:09:51 KST
npx wrangler d1 time-travel restore jungil-lost-and-found --bookmark 000000c7-00000000-0000510f-43a38ea17379bde8fc22823ba1b8d3fa
# ADMIN_DB: 스키마 마이그레이션 전 17:08:31 KST
npx wrangler d1 time-travel restore jihs-lostnfound-admin --bookmark 00000001-00000000-0000510f-59ad0a0b4d3f03cfacf2737faf40ce10
```

원격 실행 응답·최종 읽기 증거는 ignore된 `outputs/admin-stage4-admin-migration.json`, `outputs/admin-stage4-content-migration.json`, `outputs/admin-stage4-final-remote-check.json`에 있어요. SQL 전문과 미실행 롤백은 `outputs/ADMIN_STAGE4_SQL_REVIEW.md`에 있어요.

### 남은 수동 단계·미검증

1. 운영자가 관리자 시크릿 세 개를 직접 준비해 Production에 등록해요. 에이전트는 TOTP 설정 스크립트를 실행하거나 키·코드를 만들지 않았어요.
2. 로컬 `workerd` 오류가 해결된 환경에서 별도 DB 두 개로 `--local` 마이그레이션과 `pages dev` 검증을 다시 해야 해요. 단위 테스트 40개·로컬 Functions 번들·Wrangler 환경별 설정 파서 검증은 통과했어요.
3. 5단계 지시 후 푸시·배포 및 Production/Preview 동작, Pages 빌드의 의존성 설치 단계와 원격 관리자 흐름을 확인해요. 실제 배포에는 아직 `ADMIN_DB`가 연결되어 있지 않고 로컬 Production 설정에만 준비되어 있어요. 배포된 Preview에서 새 코드의 503도 미검증이에요.

4단계 로컬 변경 파일은 아직 커밋하지 않았어요. 이전 단계의 로컬 커밋은 보존했어요.

로컬 실제 Pages 런타임 검증은 Windows 런타임 오류가 해결된 환경에서 재시도가 필요해요. 기존 공개 사진의 1년 캐시, R2 삭제 실패 시 고아 사진, 숨김 조건 없이 resolved 게시물을 삭제하는 Cron Worker는 이전 단계의 알려진 한계로 그대로 남아 있어요.
