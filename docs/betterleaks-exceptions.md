# Betterleaks 오탐 예외

## 조사 근거

- [현재 파일 검사: 39건](https://github.com/mchany/jihs-lostnfound/actions/runs/44004631244)
- [전체 Git 이력 검사: 86건](https://github.com/mchany/jihs-lostnfound/actions/runs/44016127658)

86건의 커밋별 소스를 대조했으며 서로 다른 문자열은 7개다.
12건은 RFC 6238의 공개 SHA-1 TOTP 테스트 벡터, 72건은 격리된 테스트의
비밀번호 또는 실패 입력, 2건은 잘못된 관리자 비밀번호 입력에도 해시 연산을
수행하는 `invalid-password-input`이다. 이 더미 문자열은 최종 입력 검증을
통과시키지 않는다. 실제 운영 환경에서 테스트 값을 재사용했는지는 별도 확인 대상이다.

## 예외 범위

`.betterleaks.toml`은 기본 규칙을 상속한다. 전역 후처리 필터에서 **탐지 규칙 ID,
정확한 값, 정확한 파일 경로**가 모두 일치하는 경우에만 제외한다.

- 공개 RFC 벡터: 확인된 관리자·신고·차단 테스트 6개 파일의 `generic-api-key`만 제외
- `test-password`: 확인된 공개 API·관리·Turnstile·신고·차단 테스트 7개 파일만 제외
- `wrong`: 관리자 중재·비밀번호 시도 제한 테스트만 제외
- `unit-test-password-phrase`: 관리자 계정·활동 테스트만 제외
- `ui-test-password-phrase`: 관리자 인증 UI 테스트만 제외
- `wrong-password-phrase`: 관리자 계정 테스트만 제외
- `invalid-password-input`: `functions/_shared/admin-password.js`만 제외

`tests/` 전체, 커밋 전체, 탐지 규칙 전체를 제외하지 않는다. 새로운 값이나 경로는
별도 조사 없이 예외에 추가하지 않는다. 같은 테스트 값을 운영 코드에 복사하면
탐지되며, 지정된 테스트 파일에도 새로운 자격증명이 들어오면 탐지된다.

## 실행 및 검증

Betterleaks v2는 설정 파일을 자동으로 읽지 않으므로 현재 파일 검사와 이력 검사에
모두 `--config .betterleaks.toml`을 명시한다. `--redact`, 컨테이너 네트워크 차단,
저장소 읽기 전용 마운트와 수동 실행의 `fetch-depth: 0` 설정은 유지한다.

보안 워크플로의 `Verify exception boundaries` 단계는 기본 설정과 예외 설정으로
같은 합성 입력을 검사한다. 허용 값 7건의 제외와 새로운 값·다른 경로·다른 규칙 등
7건의 탐지 유지를 확인한다. 실제 서비스나 인증 제공자에 요청하지 않는다.

```sh
node scripts/check-betterleaks-exceptions.mjs
```

Docker와 CI에서 사용하는 Betterleaks 이미지가 필요하다. 수정 시 push의 현재 파일
검사와 수동 실행의 전체 Git 이력 검사를 모두 확인한다.
