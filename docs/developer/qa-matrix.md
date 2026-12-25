# QA 검증 매트릭스

역할·플랫폼·기능별로 **어디까지 실제로 실행해 확인했는지** 기록한다. 검사 절차와 병합 기준은 [변경 검증과 품질 게이트](../QUALITY-GATE.md), 확장 실행의 구성은 [확장 E2E 회귀 검사](expanded-e2e-quality-gate.md)를 따르며 여기에 반복하지 않는다. 이 표는 기록 시점의 상태이며 이후 커밋의 통과를 뜻하지 않는다.

## 읽는 법

| 상태 | 뜻 |
| --- | --- |
| VERIFIED | 표에 적은 수준으로 실제 실행해 통과 |
| PARTIAL | 일부만 실행. 빠진 부분을 비고에 적음 |
| MISSING | 검증 가능하지만 아직 시험이 없거나 실행하지 않음 |
| NOT_APPLICABLE | 해당 플랫폼·역할에 기능이 없음 |
| BLOCKED | 기기·계정·외부 자원이 없어 실행할 수 없음 |

검증 수준: unit / integration(격리 PostgreSQL) / HTTP(실제 서버) / browser / emulator / device. "모바일 클라이언트"는 앱의 클라이언트 코드를 Node에서 실행한 HTTP 계약 검사이며 앱 화면 검증이 아니다. 모바일 웹은 브라우저 에뮬레이션이며 실기기 검증이 아니다. 데이터는 모두 합성이고 Blob은 루프백 대체 저장소다.

## 근거 실행

| 약칭 | 실행 | 대상 SHA |
| --- | --- | --- |
| CI-EXP | 확장 E2E 회귀 [51833108695](https://github.com/Human-Renaissance-Academy/hra/actions/runs/51833108695) (`qa-web` 196/196, `qa-cross` 통합 11·여정 10·계정 2, skip 0) | `67c0af2` (#697) |
| CI-PR | #697 필수 CI [51833108629](https://github.com/Human-Renaissance-Academy/hra/actions/runs/51833108629), 모바일 서버 실통합 [51833108696](https://github.com/Human-Renaissance-Academy/hra/actions/runs/51833108696) | `67c0af2` |
| CI-ANDROID | Android 에뮬레이터 E2E [51807451648](https://github.com/Human-Renaissance-Academy/hra/actions/runs/51807451648), [51833108706](https://github.com/Human-Renaissance-Academy/hra/actions/runs/51833108706) | `4530ebe` (#690), `67c0af2` |
| L-API | 로컬 실행(Node 24, PostgreSQL 16) | `2e93ad8` (#691) |
| L-WEB | 로컬 실행 | `713852b` (#694) |
| L-CROSS | 로컬 실행 | `99d00bd` (#693) |

## Web (PC · 모바일 에뮬레이션)

PC는 Chromium·Firefox·WebKit·Edge, 모바일은 Chromium·WebKit 에뮬레이션(320~768px, 가로 667x375)이다. Edge는 CI-EXP에서만 실행한다.

| 기능 | 역할 | 플랫폼 | 수준 | 상태 | 근거 | 비고 |
| --- | --- | --- | --- | --- | --- | --- |
| 공개 화면·검색·페이지 이동 | 비로그인 | PC | browser | VERIFIED | CI-EXP `qa-web` | |
| 로그인(키보드·빈 값·오류) | 관리자 | PC | browser | VERIFIED | CI-EXP `qa-web` | |
| 직접 URL 접근 거부 | 비로그인·PENDING·MEMBER·FACULTY | PC | browser | VERIFIED | CI-EXP `qa-web` | |
| 자료 PDF 내려받기·교수용 차단 | MEMBER | PC·모바일 | browser | VERIFIED | CI-EXP `qa-web` | |
| 내 과제 목록·상세·타 기수 404 | MEMBER | PC | browser | VERIFIED | CI-EXP `qa-web` | |
| 강의자료 업로드 | FACULTY | PC | browser | PARTIAL | CI-EXP `qa-web`, `qa-cross` | 성공 업로드는 대체 저장소, 수정·삭제 화면 미검증 |
| 회원 승인·삭제 확인 | ADMIN | PC | browser | VERIFIED | CI-EXP `qa-web` | |
| 공지 작성·공개·수정·삭제 | ADMIN | PC | browser | VERIFIED | CI-EXP `qa-web` | |
| 안내서·양식·주차 텍스트 CRUD | ADMIN | PC | browser | MISSING | - | |
| 좁은 화면 넘침·메뉴·달력·마이페이지 | 비로그인·MEMBER·FACULTY·ADMIN | 모바일 | browser | VERIFIED | CI-EXP `qa-web` | |
| 실제 OAuth(Google·Kakao) | 전체 | PC·모바일 | - | BLOCKED | - | 자격정보를 쓰지 않음. 합성 경계는 unit |
| 실제 private Blob 저장·다운로드 | 전체 | Web | - | BLOCKED | - | 전용 QA 저장소 없음 |
| 실제 iOS Safari·Android 브라우저 | 전체 | 모바일 | device | BLOCKED | - | 기기 없음 |

## 학사

| 기능 | 역할 | 플랫폼 | 수준 | 상태 | 근거 | 비고 |
| --- | --- | --- | --- | --- | --- | --- |
| 명부·과제 관리, 제출·다운로드·경합·CSV | 학사 승인자·MEMBER, ADMIN·FACULTY 거부 | Web | browser+HTTP | VERIFIED | CI-EXP G1 | |
| 공개 → 제출(Web·모바일 클라이언트) → 반대편 확인·열람 권한 | 승인자·MEMBER | Web·모바일 클라이언트 | browser+HTTP | PARTIAL | CI-EXP `qa-cross` | 교수 검토 배정의 허용 사례 미검증 |
| 기수·역할 변경의 기존 로그인 반영 | MEMBER·PENDING | Web·API | browser+HTTP | VERIFIED | CI-EXP `qa-cross` | |
| 출결·정정 승인 | 어드바이저·조교 | 서버 | integration | PARTIAL | CI-PR | 화면은 G2 비활성으로 browser 미실행 |

## API · 모바일 세션

| 기능 | 역할 | 플랫폼 | 수준 | 상태 | 근거 | 비고 |
| --- | --- | --- | --- | --- | --- | --- |
| 공동 자료의 쿠키·Bearer 권한 일치 | 비로그인·PENDING·MEMBER·기수 미배정·FACULTY·ADMIN | Web·API | HTTP | VERIFIED | CI-EXP `qa-cross`, L-API | |
| 모바일 Bearer 세션 발급·만료·회전·재사용 거부 | 역할별 | API | HTTP | VERIFIED | CI-PR | |
| 계정 전환 시 이전 사용자 데이터·파일·재개 기록 격리 | MEMBER A→B | 모바일 클라이언트 | HTTP | VERIFIED | CI-EXP `qa-cross` | SecureStore·파일 시스템은 대체 구현 |
| 전송·확정 중 연결 끊김 후 재시도, 중복 제출 0 | MEMBER | Web·모바일 클라이언트 | browser+HTTP | VERIFIED | CI-EXP `qa-cross` | 모바일 "이어서 제출" 동작은 #696에서 변경 예정 |
| 수업일지 문서 API(플래그 on) | MEMBER | 모바일 클라이언트 | HTTP | PARTIAL | CI-EXP `qa-cross` | 격리 서버에서만 on, 합성 HWP·HWPX |
| 강의자료·주차 텍스트 화면 | MEMBER | 모바일 앱 | - | NOT_APPLICABLE | - | 앱에 화면 없음(API 목록·파일만 확인) |

## Android · iOS 앱

| 기능 | 역할 | 플랫폼 | 수준 | 상태 | 근거 | 비고 |
| --- | --- | --- | --- | --- | --- | --- |
| 로그인 거부·승인 대기 차단 | PENDING 등 | Android | emulator | VERIFIED | CI-PR | #697 필수 CI [51833108629](https://github.com/Human-Renaissance-Academy/hra/actions/runs/51833108629), 모바일 서버 실통합 [51833108696](https://github.com/Human-Renaissance-Academy/hra/actions/runs/51833108696) | `67c0af2` |
| CI-ANDROID | debug 빌드 |
| 홈·일정·자료실·내 정보, 세션 복원 | MEMBER | Android | emulator | VERIFIED | CI-PR | #697 필수 CI [51833108629](https://github.com/Human-Renaissance-Academy/hra/actions/runs/51833108629), 모바일 서버 실통합 [51833108696](https://github.com/Human-Renaissance-Academy/hra/actions/runs/51833108696) | `67c0af2` |
| CI-ANDROID | |
| PDF 제출·보호 파일 다시 받기 | MEMBER | Android | emulator | PARTIAL | CI-PR | #697 필수 CI [51833108629](https://github.com/Human-Renaissance-Academy/hra/actions/runs/51833108629), 모바일 서버 실통합 [51833108696](https://github.com/Human-Renaissance-Academy/hra/actions/runs/51833108696) | `67c0af2` |
| CI-ANDROID | 뷰어·공유 시트 내용 미확인, 업로드는 합성 저장소 |
| 계정 전환 뒤 캐시 삭제 | MEMBER | Android | emulator | VERIFIED | CI-PR | #697 필수 CI [51833108629](https://github.com/Human-Renaissance-Academy/hra/actions/runs/51833108629), 모바일 서버 실통합 [51833108696](https://github.com/Human-Renaissance-Academy/hra/actions/runs/51833108696) | `67c0af2` |
| CI-ANDROID | |
| 수업일지·HWP 열기, 공지 검색, 429, 업로드 재개, 글자 확대·TalkBack, 업데이트·재설치 | MEMBER | Android | emulator | MISSING | - | 자동화 없음 |
| release 서명 빌드·실기기 | 전체 | Android | device | BLOCKED | - | 기기·서명키 없음([실기기 절차](android-device-test-matrix.md)) |
| 시뮬레이터·실기기 | 전체 | iOS | device | BLOCKED | - | Mac·계정 없음. JS 번들 export만 CI 통과([점검표](ios-compatibility-qa.md)) |

## 실행 조건

- `qa-web`·`qa-cross`는 매일 예약, 수동 실행, QA 시험 자체를 바꾸는 PR에서 실행한다. 필수 검사가 아니며 일반 제품 PR은 막지 않는다. 예약 실패는 Actions 기록으로 확인한다.
- skip·실행 0건은 실패 처리한다. 공개 산출물 검사가 지원하는 보고서가 없어 artifact를 올리지 않는다.
- Android 에뮬레이터 E2E는 `android-emulator-e2e.yml`(#690)의 조건을 따른다.
