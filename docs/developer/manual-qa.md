# 격리 수동 QA (카카오 계정 없이)

실행할 때마다 새 PostgreSQL·파일 저장소·Next 서버를 만들고 합성 계정으로 역할별 화면을 확인하는 절차입니다(#660). 운영 DB·Blob·OAuth·실제 계정은 쓰지 않으며 종료하면 데이터가 모두 지워집니다. 겨울합숙 [합성 데이터 실습 환경](../getting-started/practice-environment.md)과는 별개입니다.

## 확인한 범위

자동 시험(`qa-web-login`, 웹 매트릭스)과 사람이 직접 조작하는 수동 확인은 다릅니다. 아래는 자동 실행과 HTTP 점검으로 확인한 범위이며, 이 문서의 4~5절을 사람이 따라 해 본 기록은 아직 없습니다.

| 환경                                                                                   | 상태                                                                                                                                                                                   |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Linux(WSL2, aarch64): Chromium·Firefox·WebKit PC, Chromium·WebKit 터치 기기 에뮬레이션 | `/__qa/login` 로그인·로그아웃·역할별 화면 진입 자동 실행(2026-12-27). WebKit은 로컬에 따로 준비한 시스템 라이브러리가 필요                                                             |
| GitHub `ubuntu-24.04`(x86_64): 위 5종과 Edge                                           | 확장 E2E의 `qa-web` job에서 실행. 결과는 해당 commit의 실행 기록을 따름                                                                                                                |
| 일반 `next start`(QA preload 없음)에서 `/__qa/login`이 404, 격리 조건 없는 실행 거부   | `tests/integration/qa-login-closed.test.mjs`(확장 E2E `qa-cross` job)                                                                                                                  |
| `run.mjs --check --manual`                                                             | 로컬과 확장 E2E `qa-cross` job에서 HTTP 점검                                                                                                                                           |
| macOS, Windows, Safari·Edge 데스크톱 앱 직접 조작                                      | 미확인. Windows 직접 실행은 실행기가 거부하므로 WSL2 사용                                                                                                                              |
| Android 에뮬레이터·실기기 화면 조작, iOS 실기기                                        | 미확인([#579](https://github.com/Human-Renaissance-Academy/hra/issues/579), [#660](https://github.com/Human-Renaissance-Academy/hra/issues/660)). 터치 에뮬레이션은 실기기 검증이 아님 |
| 수동 브라우저·Android의 파일 제출                                                      | 지원하지 않음. 업로드는 자동 `[UPLOAD]` 시험이 대신 확인(WebKit 제외)                                                                                                                  |

## 1. 시작

저장소 루트와 `apps/mobile`에 `.env` 파일이 없는 작업 폴더가 필요합니다. Node 24와 PostgreSQL 실행 파일 폴더를 지정합니다.

```bash
export HRA_TEST_PG_BIN=/path/to/postgresql/bin
npm run build
node tests/support/qa/run.mjs --manual --port 3000
```

`QA_LOGIN http://localhost:3000/__qa/login`이 나오면 준비된 것입니다. `--check`를 더하면 계정·권한·다운로드를 HTTP로 점검하고 끝납니다.

`/__qa/login`은 격리 실행기의 서버에만 있습니다. 앱 코드에는 이 경로가 없어 배포물이나 `npm start`에서는 404입니다(`tests/integration/qa-login-closed.test.mjs`). 일반 `/login`(소셜)과 `/admin/login`은 바뀌지 않습니다.

## 2. 계정

비밀번호는 모두 `tests/support/resource-qa-postgres.mjs`의 `qaPassword`(이 실행에만 존재하는 합성 값)입니다. 로그인 화면에서 역할을 누르면 이메일이 채워집니다.

| 화면의 이름     | 이메일                          |
| --------------- | ------------------------------- |
| 학생 A(20기)    | `member@resource-qa.invalid`    |
| 학생 B(20기)    | `peer-a@academic-g1.invalid`    |
| 학생 C(21기)    | `student-b@academic-g1.invalid` |
| 교수            | `faculty@academic-g1.invalid`   |
| 학사 승인자     | `faculty@resource-qa.invalid`   |
| 홈페이지 관리자 | `admin@resource-qa.invalid`     |
| 승인 대기       | `pending@resource-qa.invalid`   |
| 기수 미배정     | `unassigned@qa.invalid`         |

같은 계정·주소에서 15분 안에 5번 틀리면 로그인이 제한됩니다. 실행기를 다시 시작하면 초기화됩니다.

## 3. 합성 데이터

공지·일정·수업일지·주차별 텍스트·자료실 파일, 진행 중·마감·미공개·다른 기수 과제가 있습니다. `--manual`은 학생 A만 제출하고 학생 B는 미제출인 진행 중·마감 과제를 더합니다. 최종 제출 후 재제출은 앱에 없는 기능이라 표본이 없습니다. 수정 흐름은 승인자가 미공개 과제를 고쳐 게시해 확인합니다.

## 4. PC·모바일 웹

반드시 `localhost` 주소로 엽니다(`127.0.0.1`과 섞으면 Cookie가 갈라집니다). 외부 연결이 막히도록 반드시 아래 옵션을 붙인 별도 프로필로 실행합니다.

```bash
chromium --user-data-dir="$(mktemp -d)" \
  --host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE localhost" \
  http://localhost:3000/__qa/login
```

**수동 브라우저에서는 과제 파일을 업로드하지 마세요.** 업로드 화면은 브라우저가 파일 저장소 제공자 주소로 직접 전송하므로 격리 저장소에 도달하지 않습니다. 업로드는 `node tests/support/qa-web-run.mjs`의 `[UPLOAD]` 시험이 확인합니다.

모바일 웹은 개발자 도구의 기기 에뮬레이션(320~768px)을 씁니다. 실제 휴대전화 검증은 아닙니다. 외부 터널로 서버를 공개하지 않습니다.

| 확인            | 기대 결과                                          |
| --------------- | -------------------------------------------------- |
| 학생 A·B의 과제 | 20기 과제만. A의 제출 파일은 B가 받을 수 없음      |
| 학생 C          | 21기 과제·주차별 텍스트만                          |
| 교수            | 교수용 자료 열람, 홈페이지 관리 화면 거부          |
| 학사 승인자     | `/admin/academics/assignments` 허용, `/admin` 거부 |
| 홈페이지 관리자 | 관리 화면 허용, 학사 과제 관리 거부                |
| 승인 대기       | 회원 화면 대신 `/pending`                          |
| 기수 미배정     | 기수 주차별 텍스트 거부                            |
| 로그아웃        | 뒤로 가기·새로고침에도 보호 화면이 열리지 않음     |

## 5. Android (미검증)

앱은 자체 로그인 화면에서 같은 계정을 씁니다. 개발 빌드만 평문 HTTP를 허용합니다. 빌드 준비는 [모바일 안내](mobile-app.md)를 따르고 결과는 [실기기 기록표](android-device-test-matrix.md)(#579)에 적습니다.

- 에뮬레이터: 개발 빌드의 기본 API 주소가 `http://10.0.2.2:3000`이므로 `--port 3000`으로 시작합니다. 서버가 WSL2 안이고 에뮬레이터가 Windows라면 연결되지 않을 수 있습니다.
- USB 실기기: `adb reverse tcp:3000 tcp:3000` 뒤 `EXPO_PUBLIC_API_BASE_URL=http://127.0.0.1:3000`을 지정해 Metro를 시작합니다. 같은 망에 서버를 열지 않습니다.
- 파일 제출은 웹과 같은 이유로 이 환경에서 확인할 수 없습니다.

## 6. 정리

실행기 터미널에서 Ctrl+C를 누르면 서버·저장소·임시 PostgreSQL을 지우고 `PASS QA_CLEANUP`을 출력합니다. 직접 만든 브라우저 프로필은 지웁니다. 실행기를 `kill -9`로 끝내면 정리되지 않습니다.
