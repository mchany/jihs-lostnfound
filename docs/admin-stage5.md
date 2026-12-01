# 관리자 도구 5단계 릴리스 절차

2026-10-25 사용자 수정 지시를 반영한 절차예요. 1~4단계 결과 전체를 `feat/admin-tool`에 통합하며 main 직접 푸시·PR 생성·머지는 하지 않아요. `select 1` 사전 확인은 사용자의 지시로 생략해요. 생략한 확인이나 실행하지 못한 검증을 통과로 표시하지 않아요.

## 통합 기준과 정적 경로

- `git merge-base origin/main HEAD`: `252b9bf7b035350ded1ca68b81f70a38230311ae`.
- 커밋 전 기준의 `origin/main..HEAD`에는 1~3단계 커밋 `4d5a813`, `e4c434b`, `36a58ef` 세 개만 있어요. 4단계 ADMIN_DB 분리는 미커밋 변경으로 통합 대상에 포함돼요.
- 프론트는 `/detail.html?id=…`로 이동하고 상세 JS가 `location.search`에서 id를 읽어요. History API·popstate·hashchange 기반 클라이언트 라우터나 `/post/<id>` 경로는 없어요. `/posts/...` 문자열은 `/api`를 붙이는 API 모듈의 요청 경로예요. 따라서 서버에 없는 프론트 경로를 홈페이지로 보내는 SPA fallback에 의존하지 않으며 `public/404.html`을 유지해요.
- 실제 Pages 프로젝트는 `jihs-lostnfound`예요. README 라이브 데모·index og:url·og:image는 이미 이 주소를 사용해요. README·public HTML·추적 문서에서 이전 프로젝트 이름은 발견되지 않았어요. 과거 ignore된 출력 보고서의 설명 문장 한 건은 실제 링크가 아니에요. 바꿀 주소가 없으므로 프로젝트명 교체용 빈 docs 커밋은 만들지 않아요. 추가로 발견되면 별도 docs 커밋으로 제안해요.

## 의존성 릴리스 날짜

npm registry의 `time` 메타데이터를 읽기 전용으로 확인했어요. 2026-10-25 KST의 시작 시각을 보수적인 기준으로 삼아도 최소 64일이 지났어요. 두 패키지는 정확 버전이며 14일 조건을 충족해요.

| 패키지 | 버전 | 릴리스 (KST) | 최소 경과일 |
| --- | --- | --- | ---: |
| otplib | 13.5.0 | 2026-08-21 23:48:15 | 64일 |
| @otplib/plugin-crypto-web | 13.5.0 | 2026-08-21 23:44:52 | 64일 |

근거는 [otplib registry 메타데이터](https://registry.npmjs.org/otplib), [web crypto 플러그인 registry 메타데이터](https://registry.npmjs.org/@otplib%2Fplugin-crypto-web)예요. 값이나 날짜를 추정하지 않았으며 상세 증거는 ignore된 `outputs/stage5-dependency-release-dates.json`에 있어요.

## 5-4 로컬 검증과 5-6 정지점

`select 1`을 다시 실행하지 않아요. 기존 실패 기록은 유지해요. 별도 로컬 DB·ADMIN_DB 및 R2로 검증하고 원격에는 쓰지 않아요. node:test, 공개 CRUD·관리자 흐름·보안 오류·헤더·정적 파일 노출·Functions 번들·공개 코드의 ADMIN_DB 0건을 각각 실제 수행 방법과 함께 보고해요. SQLite 단위 검증과 실제 Pages HTTP 검증을 구분해요.

현재 Wrangler Pages는 `--config`로 임의 설정 파일 경로를 받지 않아요. 별도 로컬 설정을 쓰려면 ignore된 테스트 프로젝트 디렉터리에 표준 이름 `wrangler.toml`을 두고 `--cwd`로 선택해요. 루트 Production 설정을 로컬 시험 설정으로 덮어쓰지 않아요. D1 명령의 `--config` 지원과 혼동하지 마세요.

사용자가 이후 **'Wrangler 미검증을 명시하고 커밋 진행'**을 명시적으로 승인했어요. 이 예외에 따라 나머지 검증과 보안 검색을 통과하면 목적별 로컬 커밋을 만들고 5-6에서 '푸시' 승인을 기다려요. `select 1` 생략을 전체 Pages 검증 통과로 해석하지 않아요. 실제 Pages 실행·로컬 D1 마이그레이션은 미검증으로 남아요. node:test 40개와 Functions 번들 성공은 이 항목의 통과를 대신하지 않아요.

재개 중 `pages dev --config`가 지원되지 않는 CLI 사용 오류를 확인해 테스트 프로젝트의 표준 파일과 `--cwd` 사용으로 바로잡았지만, 이후에도 `workerd` 접근 위반이 재현됐어요. 그 실행에서 전체 바인딩·HTTP 흐름을 검증하지 못했으므로 해당 임시 프로젝트를 검증된 로컬 개발 설정으로 배포하지 않아요. 오류를 감추거나 인증·테스트 조건을 완화하지 않았어요.

## 5-7 Preview

아래는 당시 관리자 기능 배포 절차입니다. 현재 Preview 검증은 운영 D1·R2와 분리한 테스트 전용 바인딩, 별도의 익명 쿠키 시크릿, Cloudflare Access를 사용합니다. 별도 바인딩을 구성하기 전에는 Preview API 검증을 생략합니다.

'푸시' 승인 뒤 `git push -u origin feat/admin-tool`만 실행해요. Preview는 Production DB/R2에 붙는다고 전제하고 **GET·HEAD만** 보내요. 로그인·글 작성·숨김·삭제 등 POST·PUT·DELETE는 보내지 않아요. 관리자 ADMIN_DB·시크릿은 Preview에 연결하지 않아요.

실제 URL에서 민감 경로 접근 불가, 공개 API 200과 응답 계약, 관리자 정적 페이지·보안 헤더, `/api/admin/session` 503, 정적 Functions 제외를 확인해요. 빌드의 의존성 설치·번들 성공을 확인하고 실패하면 로그를 보고한 뒤 재시도 승인을 기다려요. PR 본문 초안만 작성하며 PR 생성과 머지는 사용자가 해요.

## 수정된 5-8 머지 전 게이트

'머지 준비 확인' 지시 후 읽기 전용으로 다음을 모두 다시 확인해요.

1. 기존 DB의 숨김 컬럼과 게시물·댓글 행 수가 릴리스 기준값과 같아요.
2. ADMIN_DB의 세 테이블과 TOTP step이 초기·이관 기준 이상이에요.
3. **Production 관리자 시크릿 세 종류의 이름이 모두 존재해요.** 이 조건은 머지 전 필수예요. 값은 조회하지 않아요.
4. 두 DB의 현재 Time Travel 북마크를 기록해요. 복원은 실행하지 않아요.
5. 실제 Preview 검증이 모두 통과했어요.
6. 마지막 정상 Production 배포 ID와 커밋을 재확인하고 롤백 후보로 기록해요.

**원래 게이트 4번인 원격 Production ADMIN_DB 바인딩 확인은 5-9로 이동해요.** 설정 출처가 `wrangler.toml`이므로 머지 전 원격 적용을 요구하지 않아요. 로컬 toml에는 Production 전용 ADMIN_DB와 기존 DB·IMAGES를 모두 유지해야 해요. 대시보드를 임의 수정하지 않아요.

## 수정된 5-9 Production 검증

'머지했어' 지시 후 새 Production 배포와 머지 커밋을 확인해요. 성공 직후 다음을 읽기 전용으로 점검해요.

- **새 배포의 Production 바인딩에 ADMIN_DB가 존재**하고 올바른 ID이며, 기존 DB·IMAGES도 유지되는지 확인해요.
- 인증 없이 `GET /api/admin/session`을 요청해 **503이 아닌 401**인지 확인해요.
- 관리자 요청이 503이면 즉시 보고해요. 관리자 API는 fail-closed이므로 **그 사실만으로 롤백을 권하지 않아요.** 공개 API·화면에 영향이 있을 때만 롤백을 권해요.
- 공개 목록 200·JSON 계약, 메인 200, 민감 정적 경로 차단, 관리자 헤더를 점검하고 로그에서 5xx·예외를 관찰해요.

공개 API 5xx·목록 비정상·기준 행 수 차이·사진이나 글 화면 손상 등 공개 서비스 영향은 기존 중단 조건을 유지해요. 롤백 대상 배포 ID를 제시하고 **사용자 승인 후에만 Pages 롤백**해요. DB·Time Travel을 되돌리지 않아요. 관리자 TEST 흐름과 force 삭제는 별도 자격 정보·TEST id·승인이 있을 때만 원래 범위대로 수행해요. 운영 글과 R2 객체를 직접 수정·삭제하지 않아요.

## 5-10 후속 제안

릴리스가 정상으로 확인된 뒤에만 후속 제안을 정리해요. **Cron Worker의 hidden 미검사 정책은 이번 릴리스에서 수정하지 않아요.** 숨김 resolved 글이 관리자 7일 보호와 별도로 자동 삭제될 수 있다는 점을 후속 제안에만 포함해요. 원본 관리자 테이블 정리·다른 구조 변경도 별도 지시 전에는 실행하지 않아요. 로컬 `.dev.vars`와 TEST 데이터가 남지 않았는지 확인하고 시크릿·OTP·토큰 값은 보고하지 않아요.
