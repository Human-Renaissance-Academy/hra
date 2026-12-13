# HRA 개발 문서

이 문서는 HRA(통합 서비스)의 운영 대상인 Web을 **실행하고, 수정하고, 확인한 뒤 반영하는 방법**을 안내합니다. 개발을 전공하지 않았더라도 필요한 일을 순서대로 찾을 수 있도록 구성했습니다.

[운영 Web](https://hra-website-theta.vercel.app) · [코드 저장소](https://github.com/Human-Renaissance-Academy/hra) · [전체 문서 지도](documentation-map.md) · [작업 우선순위](https://github.com/Human-Renaissance-Academy/hra/issues/300)

## 처음 참여한다면

겨울합숙에서는 홈페이지를 실제로 개선하는 Contributor로 참여합니다. 모든 학생이 [사용자 문제부터 리뷰와 회고까지](contributing/software-engineering.md) 같은 절차를 따르고, 구현 범위를 선택합니다.

1. [난이도별 작업](contributing/tasks-by-level.md)에서 문서·화면·기능 중 첫 작업을 고릅니다.
2. [첫 Fork와 PR](contributing/fork-pr.md)에서 GitHub 웹·Desktop·CLI 중 한 가지 방법으로 시작합니다. 문서 실습에는 GitHub 웹만으로 충분합니다.
3. 화면을 개발할 때는 [사전 준비](getting-started/prerequisites.md) → [개인 Fork와 설정](getting-started/clone-and-setup.md) → [첫 실행](getting-started/first-run.md)을 따릅니다.
4. [AI 코딩 에이전트](contributing/ai-tools.md)로 코드 위치를 찾고 변경을 검토합니다. [용어집](getting-started/glossary.md)에서 Git과 개발 용어를 찾아봅니다.

## 하려는 일로 찾기

| 하려는 일 | 읽을 문서 |
| --- | --- |
| 문구·색상·페이지를 바꾸기 | [사이트 수정](CUSTOMIZATION.md), [폴더별 역할](GUIDE.md) |
| 기능을 추가하고 PR을 만들기 | [협업 절차](contributing/workflow.md), [코드 규칙](contributing/conventions.md), [작업 난이도](contributing/tasks-by-level.md) |
| 오류를 확인하고 배포 준비하기 | [품질 확인](QUALITY-GATE.md), [빌드·배포](contributing/build-and-deploy-safety.md), [릴리스](contributing/releasing.md) |
| 관리자 화면을 사용하기 | [관리자 안내](ADMIN-GUIDE.md), [모집 접수 정책](recruitment-intake-policy.md) |
| DB나 파일 저장을 바꾸기 | [DB 안내](DATABASE.md), [DB 변경 절차](developer/database-change-procedure.md), [자료 파일 정책](resource-file-access-policy.md) |
| 로그인·배포 환경을 설정하기 | [환경 분리](developer/environment-strategy.md), [배포](DEPLOYMENT.md), [카카오 설정](KAKAO-LOGIN-SETUP.md) |
| 학사 기능을 개발하기 | [학사 로드맵](ACADEMIC-MANAGEMENT-ROADMAP.md), [과제 제출 범위](ASSIGNMENT-SUBMISSION-SCOPE.md), [학사 상세 문서 목록](documentation-map.md) |
| Android 앱·API v1과 장기 구조 보기 | [Android 출시 재개 결정(#576)](decisions/2026-11-20-android-play-release-resume.md), [과거 동결 결정(#491)](decisions/2026-11-19-mobile-api-freeze.md), [모바일 앱 안내](developer/mobile-app.md), [조건부 목표 아키텍처](developer/platform-architecture.md), [과거 확장 로드맵](PLATFORM-ROADMAP.md) |
| AI 도구와 함께 작업하기 | [AI 도구 사용 안내](contributing/ai-tools.md) |

## 현재 상태를 읽는 방법

| 표시 | 의미 | 다음에 확인할 것 |
| --- | --- | --- |
| 현재 구현 | 코드와 테스트가 저장소에 있음 | 실제 환경의 설정·DB 준비·권한 |
| 운영 확인 필요 | 기능 공개나 실제 데이터 처리 전 확인이 남음 | 담당자와 운영 검증 기록 |
| 목표·설계 | 앞으로 구현할 구조나 기능 | 해당 이슈의 승인된 범위 |
| 정책 미정 | 업무 규칙이 결정되지 않음 | 담당 정책 이슈의 결정 |
| 특정 날짜의 검증 기록 | 당시 버전과 환경에서 확인한 결과 | 현재 변경에 필요한 재검증 |

학사 G1(학생 명부·개인 과제·비공개 파일·화면)과 G2/G3(출결·운영 인력·교수 과제 피드백)는 코드에 있으나 기본 비활성이며 운영 활성화는 #280·#142·#143 승인을 기다립니다. 모바일 앱과 API v1은 2026-11-20 결정(#576)에 따라 Android Google Play 출시에 필요한 범위만 개발하며 아직 스토어에 출시되지 않았습니다. iOS 출시는 계획이 아닙니다. **기능 코드의 존재, 기능 설정의 활성화, 실제 운영 검증을 구분해서 읽어 주세요.**

## 필요한 문서만 먼저 읽기

홈페이지 콘텐츠를 수정하는 작업에 학사 DB 설계 전체가 필요한 것은 아닙니다. 반대로 개인 제출 파일이나 계정 연결을 바꾸는 작업에는 화면 안내만으로 충분하지 않습니다. 해당 기능의 정책 → 구현 계약 → 검증·운영 절차 순서로 확인합니다.

문서의 내용이 코드와 다르면 임의로 운영 데이터를 바꾸지 말고, 서로 다른 파일·명령·관찰 결과를 이슈에 적습니다. 문서 변경도 [협업 절차](contributing/workflow.md)의 리뷰를 거칩니다.

