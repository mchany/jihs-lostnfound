<p align="center">
  <img src="public/school-emblem-dark.png" width="100" />
<p/>

# <p align="center">중일분실물찾기<p/>
<p align="center">중일고등학교 교내 분실물 및 습득물 찾기 게시판<br>© 2026 mchany. All rights reserved.<p/>

<div align="center">
  
![Cloudflare](https://img.shields.io/badge/Cloudflare-%23F38020.svg?style=for-the-badge&logo=Cloudflare&logoColor=white)
![JavaScript](https://img.shields.io/badge/javascript-%23323330.svg?style=for-the-badge&logo=javascript&logoColor=black&color=F0DB4F)
![HTML5](https://img.shields.io/badge/html5-%23E34F26.svg?style=for-the-badge&logo=html5&logoColor=white)
![CSS](https://img.shields.io/badge/css-%23663399.svg?style=for-the-badge&logo=css&logoColor=white)


[![Static Badge](https://img.shields.io/badge/jungil--losts.info-badge?style=for-the-badge&logo=cloudflare&logoColor=f48120&label=Live%20Page&color=f48120)](https://jungil-losts.info)

</div>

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

### 공개 서비스 보안 운영

| 기능 | 운영 기준 |
| --- | --- |
| [익명 식별](docs/anonymous-identity.md) | 180일 HttpOnly 쿠키로 공개 글·댓글 작성자를 식별하고 신고·차단·비밀번호 입력 제한에 사용합니다. 관리자 인증은 별도입니다. |
| [비밀번호 반복 입력 제한](docs/password-attempt-limits.md) | 같은 쿠키와 대상은 10분에 10회, 쿠키 전체는 분당 60회까지 허용합니다. 한도를 넘으면 재시도 가능 시점을 응답하며, 반복 시도에는 추가 Turnstile 인증을 요구할 수 있습니다. |
| [게시물·댓글 신고](docs/content-reports.md) | 쿠키당 대상별 1회, 전체 시간당 20회까지 요청할 수 있습니다. 신고는 관리자 검토 목록에 쌓입니다. 관리자는 숨김·신고 반려·숨김 복구·영구 삭제를 할 수 있습니다. |
| [이용자 차단](docs/user-blocks.md) | 작성 당시의 익명 쿠키를 기준으로 사유를 기록하고 기간제 또는 영구 차단을 적용합니다. 차단 안내에는 기간·해제 예정 시각·사유를 표시하며, 관리자는 **차단된 유저** 탭에서 조회·해제합니다. |

## 라이선스 및 이미지 출처

© 2026 mchany. All rights reserved. 학교 로고와 이미지는 각 권리자의 이용 조건을 따릅니다.

- [`school-emblem.png`](public/school-emblem.png)는 [중일고등학교](https://jungilhs.djsch.kr)의 교표입니다.
- [`school-emblem-dark.png`](public/school-emblem-dark.png)와 [`thumbnail.png`](public/thumbnail.png)는 해당 교표를 바탕으로 제작했습니다.

학교 로고와 이미지를 재사용하려면 권리자의 허가나 자료별 이용 조건을 먼저 확인해야 합니다.
