# 과거 과제 Drive 아카이브 설계 (비활성)

[#164](https://github.com/Human-Renaissance-Academy/hra/issues/164)의 2026-12-27 운영자 결정에 따라, 비공개 Drive와 관리 시트에 정리된 16~20기 과거 과제를 **읽기 전용**으로 활용합니다. 원본을 Blob으로 복제하지 않습니다.

**현재 상태:** 계약·정규화·공급자, DB 표 SQL(미적용), dry-run·apply·수동 연결·인가 서비스, 승인자 화면·다운로드 경로, 학생 본인·허용 교수의 읽기 전용 화면(별도 플래그, 기본 비활성), 합성 시험, 운영자용 아래 "실제 연결 사전 점검" 명령이 있습니다. 실제 Google 접속은 한 번도 하지 않았습니다. 기능 플래그는 기본 비활성이며 운영에서 사용하는 기능이 아닙니다.

## 모듈 경계

위치는 `src/features/academics/archive/`입니다. G1 제출 표·상태·의미는 바꾸지 않습니다.

| 파일 | 책임 | 단계 |
| --- | --- | --- |
| `contracts.ts` | 셀·파일·레코드 타입, 고정 오류 코드 | 1 |
| `metadata-normalizer.ts` | 시트 행 정규화, 예외 표시, 출처 키 (순수 함수) | 1 |
| `archive-provider.ts` | 읽기 전용 공급자 계약 | 1 |
| `google-http.ts`, `google-auth.ts` | 고정 호스트 요청, timeout·재시도, 서비스 계정 토큰 | 1 |
| `google-sheets-provider.ts`, `google-drive-provider.ts` | 실제 REST 공급자 (전송 계층 주입) | 1 |
| `fake-provider.ts` | 합성 환경용 메모리 공급자 | 1 |
| `repository.ts`, `application-service.ts`, `authorization.ts`, `sync-planner.ts`, `provider-config.ts` | 저장, 동기화, 연결, 인가 | 2 |
| `portal-service.ts` | 학생 본인·허용 교수의 목록·다운로드 인가 | 4 |
| `preflight.ts` | 합성 폴더·시트의 실제 연결 사전 점검 | 1 |
| download-service, 승인자 화면·경로 | 다운로드와 조회 | 3 |

## 시트 해석 규칙

- 기수는 `18`, `18기`, `HRA18`(`HRA 18`, `HRA-18` 포함) 표기만 1~99로 읽습니다. 다른 접두사, 0으로 시작하는 수, 세 자리 수는 `INVALID_COHORT`입니다.
- 버전상태 `대용량유효`·`대용량만료`는 최종·이전을 알 수 없으므로 `UNKNOWN`입니다. Drive 파일 링크가 없으면 `SEPARATE_STORAGE`이고 만료는 `SEPARATE_STORAGE_EXPIRED` 표시를 더합니다. Drive 파일 링크가 있으면 그 파일을 씁니다.
- 열: 기수, 수업일, 담당교수, 분야, 과제명, 조, 제출자, 제출일, 버전상태, 비고, 이메일제목, 메일링크, 드라이브_파일명, 드라이브_링크. 하나라도 없거나 중복이면 전체를 거부합니다.
- 사용자 칩은 [`CellData.chipRuns`](https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/cells)의 `personProperties.email`, 표시명은 셀 메모(`note`)에서 읽고 `원본 메일 제출자 표시명: ` 접두사는 제거합니다. 칩 표시값이 그 이메일이거나 `@`이면 비교하지 않고, 그 밖의 값이 메모와 다르면 검토 대상으로 표시합니다. 복수 칩은 `MULTIPLE_SUBMITTERS`입니다. 어느 경우에도 계정·학적을 자동 연결하지 않습니다.
- 수업일과 제출일은 별도 값입니다. '조'가 비었거나 불명확하면 `UNKNOWN`이며 조 제출을 조원 전원의 실적으로 보지 않습니다.
- Drive 파일이 없으면 `SEPARATE_STORAGE`(대용량 별도 관리)·`MAIL_ONLY`·`EXTERNAL_LINK`·`MISSING`으로 구분합니다. 외부 링크는 수집하지 않습니다.
- 출처 키는 행 번호·버전상태·파일 ID를 쓰지 않습니다. 저장 유일성은 `(sourceKey, driveFileId)`로 하고, 파일이 나중에 연결되면 새 항목이 아니라 변경으로 봅니다. 기수·과제명·제출자 등 키 재료를 시트에서 고치면 새 키가 되므로 dry-run에서 원본 누락과 새 항목으로 검토합니다.
- 출처 키는 salt 없는 SHA-256이고 재료에 제출자 이메일·이름이 들어갑니다. 후보 값을 대입해 확인할 수 있으므로 **개인정보로 취급**해 로그·외부에 내보내지 않고 보존·파기 대상에 포함합니다(#142).
- 키 충돌: 메타데이터가 같고 파일·버전상태·비고 등이 다른 행은 같은 `sourceKey`를 가지며 모두 `SOURCE_KEY_COLLISION`입니다. 파일 ID가 다르면 `(sourceKey, driveFileId)`로 구분됩니다. 파일 ID까지 같거나 둘 다 없으면 저장 키가 겹치므로 자동 반영하지 않고 검토 대상으로 남깁니다.
- 조 표기는 `개인`, 숫자(`2`, `2조`, `2팀`, `1, 2조`), 문자+`조`/`팀`, `조별`·`팀별`만 인정합니다. `-`, `없음`, `X` 등 그 밖의 값은 `UNKNOWN`입니다.
- Google 문서 형식 링크(`docs.google.com`, `rtpof=true` 제외)는 원본 파일이 아니므로 `EXTERNAL_LINK`입니다. 최종본의 일반 Drive 파일 URL과 고유한 파일명이 한 줄씩 대응하고 허용 폴더 목록과 모두 일치하면 파일별로 분리합니다. 각 파일에 MULTIPLE_FILE_LINKS를 남기고 별도로 확인·승인합니다. 그 밖에 파일 링크가 여러 개면 어느 파일인지 정하지 않아 `driveFileId`는 비우고 `availability` 값은 `MISSING`이 됩니다. 다만 파일이 없다는 뜻의 `NO_DRIVE_FILE` 표시는 붙이지 않고 `MULTIPLE_FILE_LINKS`로 표시해 사람이 고를 때까지 검토 대상으로 둡니다. 메일 열의 `-`·`없음`은 메일 근거로 보지 않습니다.
- 완전 중복 행, 키 충돌, 한 파일을 여러 행이 가리키는 경우를 각각 표시합니다. 내용 동일성은 이름·크기가 아니라 파일 ID와 MD5/SHA-256으로 판정합니다.

## 다운로드 검증 계약

- `openFile`은 호출자가 넘긴 승인 당시 값(SHA-256, MD5, revision) 중 있는 것을 모두 현재 메타데이터와 대조하고, 하나라도 다르면 본문을 요청하지 않고 `CHANGED`입니다.
- 전송 중에는 크기와 Drive가 알려준 SHA-256·MD5를 모두 계산해 대조합니다.
- **검증 한계:** Drive가 해시를 주지 않는 파일은 크기(와 호출자가 넘긴 revision)만 확인하므로 같은 크기의 다른 내용은 발견하지 못합니다. 해시는 Drive의 메타데이터와 비교하는 것이며 원본 메일 첨부와의 일치를 보증하지 않습니다.
- 이동·삭제·권한 철회는 요청마다 다시 확인합니다. 다만 폴더 공유만 해제하면 목록 요청은 오류가 아니라 빈 결과가 될 수 있으므로, 빈 목록을 삭제로 해석하지 않습니다. 동기화는 Drive 목록이 비었는데 시트나 저장 항목이 파일을 가리키는 경우, 또는 시트에 행이 없는데 같은 원본의 저장 항목이 있는 경우 계획을 만들지 않고 `SOURCE_EMPTY`로 거부합니다. 일부 하위 폴더만 접근을 잃으면 해당 항목이 `INACCESSIBLE`로 표시되며 저장한 해시와 연결은 남습니다.

## 데이터 모델과 동기화

SQL은 `scripts/migrate-academic-archive.sql`입니다. 적용은 [DB 변경 절차](database-change-procedure.md)를 따르며 운영에는 적용하지 않았습니다.

| 표 | 내용 | 제약 |
| --- | --- | --- |
| `academic_archive_items` | 출처 키, Drive 파일 ID·revision·해시·형식·크기, 시트 메타데이터, 접근·원본·연결 상태, `row_version` | `(source_key, drive_file_id)` 유일(NULL 포함), 삭제 거부 |
| `academic_archive_links` | 승인자가 확인한 학적 연결과 해제 시각 | 활성 연결 유일, 기수 일치, 개인 항목은 한 명, 삭제 거부 |
| `academic_archive_faculty_grants` | 승인자가 항목별로 허용한 교수 열람과 철회 시각, 재확인 표시 | 활성 허용 유일, 삭제 거부 |
| `academic_archive_access_log` | 행위·결과·상관 ID | 추가 전용. 파일명·이메일·Drive ID·URL 저장 안 함 |

- 제출자 이메일·표시명은 미연결 검토에 필요한 동안만 두며 보존 기간은 [#142](https://github.com/Human-Renaissance-Academy/hra/issues/142)에서 정합니다. 그전에는 삭제 거부 트리거를 유지하고, 파기 방법은 별도 SQL로 정합니다. `source_key`도 개인정보로 취급해 화면·로그에 내보내지 않는 것이 원칙이며, dry-run 결과의 값은 승인자 서버 처리에만 씁니다. 메일 제목·링크 원문은 저장하지 않습니다.
- dry-run(`previewArchiveSync`)은 쓰기 0건입니다. 결과는 `NEW`·`CHANGED`·`DUPLICATE`·`PREVIOUS_VERSION`·`UNLINKED`·`SOURCE_MISSING`·`ACCESS_REVOKED`·`REVIEW_REQUIRED`·`OTHER_SOURCE`이며 한 항목이 여러 분류에 들 수 있습니다.
- **원본 범위:** 관리 시트 문서·탭 하나가 원본 하나이며 항목에 그 해시(`source_scope`)를 저장합니다. 동기화는 같은 범위의 항목만 갱신하거나 `MISSING`으로 표시합니다. 다른 범위에 같은 출처 키가 있으면 만들지 않고 `OTHER_SOURCE`로 알립니다. 탭 이름을 바꿔도 다른 원본으로 봅니다.
- **확인한 기수:** 미리보기는 이번 시트에서 읽은 기수와 16~20기 중 확인하지 못한 기수를 따로 알립니다. 폴더에 과거 파일이 있다는 사실은 그 기수가 동기화 범위라는 근거가 아니며, 미확인은 과제가 없다는 뜻이 아닙니다.
- 화면용 미리보기에는 행 번호·분류·표시 코드·내부 항목 ID만 담고 출처 키·원본 범위·파일 해시·파일 ID는 담지 않습니다. `planHash`는 반영 대조에 필요해 남깁니다.
- apply(`applyArchiveSync`)는 승인자가 본 `planHash`를 받아 다시 계산한 계획이 같을 때만 SQL 함수 한 번(한 트랜잭션)으로 반영합니다.
- 가짜 공급자를 쓰는 비운영 실행 밖에서는 `ACADEMIC_ARCHIVE_APPLY_ENABLED=true`와 일치하는 `ACADEMIC_ARCHIVE_APPROVED_PLAN_HASH`가 모두 있어야 합니다.
- 반복 실행과 행 정렬 변경은 중복을 만들지 않습니다. 시트에서 사라진 항목은 `MISSING`으로만 표시합니다. 시트에서 파일 링크만 지워지거나 여럿이 된 기존 항목은 쓰지 않고 검토 대상으로 둡니다.
- 연결한 항목의 파일·메타데이터가 바뀌면 `RECHECK`가 됩니다. 연결마다 `needs_recheck`가 표시되며, 승인자가 각 연결을 다시 승인하거나 해제해야 `LINKED`가 됩니다.
- 연결·해제·단위 확인은 승인자가 본 `rowVersion`(`expectedVersion`)이 현재와 같을 때만 기록합니다(`ITEM_STALE`).
- 시트에서 과제명·조·수업일·제출일·기수·제출자·파일명·메일 정보를 고치면 출처 키가 바뀌어 **새 항목**이 만들어집니다. 이전 항목은 `MISSING`이 되고 연결은 이전 항목에 남으므로 승인자가 검토해 다시 연결합니다. 자동 병합은 하지 않습니다.
- Drive는 삭제와 권한 철회를 모두 404로 돌려줄 수 있어 둘을 단정하지 않고 `INACCESSIBLE`로 기록합니다.

## 서비스 인터페이스

`application-service.ts`: `previewArchiveSync`, `applyArchiveSync`, `listArchiveItems`, `getArchiveItem`, `linkArchiveItem`, `unlinkArchiveItem`, `confirmArchiveUnit`, `authorizeArchiveDownload`, `recordArchiveDownloadFailure`. 실패는 `ArchiveServiceError`의 고정 코드이며 원본 공급자 오류는 `ArchiveError`로 전달됩니다. `authorizeArchiveDownload`의 반환값은 서버 전용이며 응답에 담지 않습니다.

## 인가 규칙

- 1차 범위는 `ACADEMIC_APPROVER_USER_ID`로 지정한 학사 승인자의 읽기 전용입니다(기존 `requireAcademicApprover` 재사용, 요청마다 확인).
- 홈페이지 `ADMIN`, `FACULTY` 역할, 어드바이저·조교 배정([#143](https://github.com/Human-Renaissance-Academy/hra/issues/143))만으로는 권한이 생기지 않습니다. 비로그인·`PENDING`·철회 계정은 거부합니다.
- 학생·교수 열람은 아래 "학생·교수 읽기 전용 열람"의 별도 플래그 뒤에 있으며 기본 비활성입니다.
- 다운로드는 인증 → 내부 ID 검증 → 객체 인가 → 감사 → 공급자 재확인 → 스트리밍 순서입니다. 클라이언트에게 Drive ID·URL을 받지도 보내지도 않습니다. 응답은 [제출 파일 다운로드](academic-submission-files.md)와 같은 `attachment`, `private, no-store`, `nosniff` 원칙을 씁니다.
- 학적 개인정보 저장 게이트 `ACADEMIC_ENROLLMENT_WRITES_ENABLED`([#142](https://github.com/Human-Renaissance-Academy/hra/issues/142))는 아카이브 동기화·연결에 적용되지 않습니다. 활성화 전에 이 쓰기를 같은 게이트에 묶을지 운영자가 결정해야 합니다.
- 기능 플래그는 `ACADEMIC_ENABLED`와 `ACADEMIC_ARCHIVE_ENABLED`(기본 비활성)입니다.

## 승인자 화면과 다운로드

- 화면은 `/admin/academics/archive`(목록·조건 검색·학생별 이력), `.../[id]`(상세·버전·수동 연결), `.../sync`(미리보기·반영)입니다. 플래그가 꺼지면 메뉴가 없고 404입니다.
- 다운로드는 `GET /api/academic/archive/[id]/file` 하나이며 내부 항목 ID만 받습니다. 비로그인 401, 비승인자 403, 플래그 비활성·없는 항목 404, 원본 변경·제공 불가 409, 200MiB 초과 413, 공급자 요청 제한 429, 그 밖의 공급자 실패 503입니다.
- 아카이브는 현재 과제의 제출 상태·미제출자 집계에 반영되지 않습니다. 학생·교수 화면은 아래 절을 따릅니다.
- 앱 수준의 동시 다운로드 제한은 두지 않았습니다. 공개 범위를 넓히기 전에 다시 검토합니다.

## 학생·교수 읽기 전용 열람

[#143 추가 권한안](https://github.com/Human-Renaissance-Academy/hra/issues/143#issuecomment-8119805892)에 따라 **운영 승인 전 비활성**입니다. `ACADEMIC_ENABLED`와 `ACADEMIC_ARCHIVE_ENABLED`가 모두 `true`인 경우에만 학생은 `ACADEMIC_ARCHIVE_STUDENT_ENABLED`, 교수는 `ACADEMIC_FACULTY_REVIEW_ENABLED`와 `ACADEMIC_ARCHIVE_FACULTY_ENABLED`로 각각 열람을 제어합니다. 해당 값이 정확히 `true`가 아니면 화면과 다운로드가 404입니다. 이전 공통 설정은 무시합니다. 담당 수업 매핑과 검토자 지정 철회 검증 전에는 교수 열람을 켜지 않습니다.

| 대상 | 볼 수 있는 조건 (요청마다 DB에서 판정) |
| --- | --- |
| 학생 (`MEMBER`) | 본인 계정에 연결된 학적이 유효(`ENROLLED`, 종료 시각 없음)하고, 그 학적에 직접 연결된 최종본이며, 연결이 해제·재확인 상태가 아니고, 항목의 기수가 학적 기수와 같음 |
| 교수 | #161 교수 계정 연결이 지금 유효하고, 승인자가 그 교수에게 항목을 허용했으며, 허용이 철회·재확인 상태가 아니고, 과제의 기수와 한국 시간 수업일이 같은 담당 수업의 최종본 |

- 이름·이메일·시트의 담당교수 표기·조 표기·`FACULTY`/`ADMIN` 역할·`schedule_sessions.facultyId`는 권한 근거가 아닙니다. 조별 자료도 직접 연결한 학생만 봅니다.
- 시트에서 사라진 항목은 보이지 않습니다. 원본이 바뀐 동기화 뒤에는 학적 연결과 교수 허용을 각각 다시 승인해야 합니다.
- 승인자는 원본과 기수·수업일이 일치하는 과제와 담당 교수를 직접 선택합니다. 계정 연결과 수업 검토자 지정, 과제별 검토 권한을 목록·파일 요청마다 확인합니다. 연결 또는 지정이 만료되면 과거 승인은 승계되지 않습니다. 기존 허용을 철회한 뒤 새로 승인하세요. 교수 열람을 끈 상태에서도 아카이브 관리가 열려 있으면 철회할 수 있습니다. #161 SQL이 없는 DB에서는 허용할 교수가 없습니다.
- 화면은 `/member/archive`, `/member/archive/review`(기수·분야·수업일·과제명 검색), 다운로드는 `GET /api/academic/archive/{mine,review}/[id]/file`입니다. 볼 수 없는 항목은 404입니다.
- 응답에는 제출자 표기, 연결 후보, 검토 코드, 해시, Drive 식별자를 담지 않습니다. 화면과 내려받기에는 원본 파일명 대신 일반 이름과 허용한 확장자만 씁니다. 문서 자체의 개인정보는 승인 전에 확인합니다.
- 다운로드는 `STUDENT_DOWNLOAD`·`FACULTY_DOWNLOAD`로 감사에 남고, 감사 함수가 권한을 다시 판정합니다. 목록 조회는 감사하지 않습니다.
- 공개 API(`/api/v1`)와 모바일 앱에는 추가하지 않았습니다.
- 수료·종료 학적, 미래 생성·등록 학적, 이전·미확인 버전은 열람을 허용하지 않습니다.
- 이음오피스에서 편집할 때는 지원 형식의 사본을 내려받아 새 이름으로 저장합니다. 포털은 원본을 덮어쓰거나 외부 편집기로 자동 전송하지 않습니다.
- 구버전 감사 제약이 남아 있으면 설치가 중단됩니다. 감사 이력을 보존하는 별도 전환을 검토한 뒤 다시 진행합니다.

## 격리 E2E

가짜 Google 응답은 `tests/support/qa-archive-preload.mjs`가 QA 격리 서버의 `fetch`에서만 만듭니다. 운영 코드에는 가짜 공급자를 고르는 설정이 없고, preload는 격리 PostgreSQL 표식이 없으면 실패합니다. 기본 E2E·CI에는 포함되지 않습니다.

```bash
npm run build
HRA_TEST_PG_BIN=<PostgreSQL bin> node tests/support/qa-archive-run.mjs
```

## 위협 모델

| 위협 | 대응 |
| --- | --- |
| 임의 파일 ID·URL 요청 | 내부 ID만 입력. ID 형식 검사, 매 요청 상위 폴더가 승인 폴더인지 확인 |
| 바로가기·외부 링크·redirect·SSRF | 바로가기 거부, Google 고정 호스트, `redirect: "manual"`, 외부 링크 미수집 |
| 승인 후 파일 교체·이동·삭제·철회 | 메타데이터 재조회, revision·MD5 기대값 대조, 크기·MD5 확인 전에는 마지막 청크 보류 |
| 과도한 용량·느린 응답·할당량 소진 | 크기·JSON 본문 상한, 헤더·청크·전체(10분) timeout, 중단 신호와 원본 취소, 최대 3회 backoff, 행·항목·깊이 상한 |
| 자격증명·개인정보 노출 | 오류는 고정 코드, URL·토큰·응답 본문 미기록, 키는 서버 비밀 설정만 |
| 시트 조작·정렬 | 행 번호를 식별자로 쓰지 않음, 자동 연결·자동 삭제 없음, 사람이 검토 |
| 악성 원본 | 실행·렌더링하지 않고 첨부로만 전달. 악성코드 검사는 하지 않음(남은 위험) |

남은 위험: 읽기 계정 키가 유출되면 그 계정에 공유된 모든 파일을 읽을 수 있습니다. 승인 폴더 검사는 앱의 방어일 뿐이므로 **공유 범위 자체를 최소화**해야 합니다. 해시가 다르면 마지막 청크를 보내지 않아 불완전한 다운로드가 되지만, 앞서 보낸 바이트는 회수할 수 없습니다.

## 인증 방식 비교

`drive.file`은 앱으로 만들었거나 사용자가 선택해 연 파일만 다루므로([Drive scope 안내](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)) 이미 쌓인 폴더 전체를 서버에서 읽는 용도에 맞지 않습니다. 다운로드에는 내용 읽기 scope가 필요하고 메타데이터 전용 scope로는 부족합니다([다운로드 안내](https://developers.google.com/workspace/drive/api/guides/manage-downloads)). `drive.readonly`는 [`spreadsheets.get`](https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/get)에도 허용되므로 scope 하나로 충분합니다.

| 방식 | 접근 범위 | 장점 | 단점 |
| --- | --- | --- | --- |
| **전용 서비스 계정 + 폴더·시트만 뷰어 공유 (권장)** | 공유한 항목만 | 사용자 동의·갱신 토큰 없음, 공유 해제로 즉시 회수 | 장기 키 관리 필요 |
| 전용 읽기 계정 + OAuth 갱신 토큰 | 그 계정이 볼 수 있는 항목 | 조직이 외부 서비스 계정 공유를 막을 때의 대안 | `drive.readonly`는 restricted scope로 검증 대상, 토큰 만료·폐기 가능 |
| 운영자 개인 OAuth | 운영자 Drive 전체 | 설정 간단 | 과도한 범위. 채택하지 않음 |
| 도메인 전체 위임 | 조직 사용자 가장 | 없음(이 용도) | 과도한 범위. 채택하지 않음 |

- 서비스 계정 이메일을 사용자처럼 파일·폴더 공유에 추가할 수 있습니다([자격증명 만들기](https://developers.google.com/workspace/guides/create-credentials)). 도메인 전체 위임은 필요하지 않습니다.
- `drive.readonly`라는 이름은 '모든 파일'이지만 서비스 계정이 실제로 읽는 범위는 그 계정에 공유된 항목입니다. 전용 계정에 다른 자료를 공유하지 않아야 합니다.
- 토큰은 [서비스 계정 JWT 방식](https://developers.google.com/identity/protocols/oauth2/service-account)(RS256, 최대 1시간)입니다. 사용자 자격증명을 서버 간 작업에 쓰지 말라는 안내와, 외부 유형·Testing 상태 앱의 갱신 토큰이 7일 만에 만료되는 조건은 [OAuth 2.0 개요](https://developers.google.com/identity/protocols/oauth2)를 참고합니다.
- Google은 가능하면 키 대신 Workload Identity Federation을 권합니다([키 관리 권장사항](https://docs.cloud.google.com/iam/docs/best-practices-for-managing-service-account-keys)). Vercel 연동은 확인하지 않았으며, 키를 쓰면 저장소에 넣지 않고 회전·폐기 담당자를 정합니다.
- 로그인용 Google OAuth 자격증명은 재사용하지 않습니다.
- 재시도는 최대 3회이며 429, 403 `rateLimitExceeded`·`userRateLimitExceeded`([할당량·오류 안내](https://developers.google.com/workspace/drive/api/guides/handle-errors)), 5xx, 연결 오류, 응답 timeout에 backoff를 적용합니다(`Retry-After`는 최대 10초). 일일·다운로드 할당량, 401·403·404·redirect, 호출자 중단, 본문 전달 중 오류는 재시도하지 않습니다. 401이면 보관한 토큰을 버립니다.

## 운영자 승인 목록

아래는 모두 미승인·미실행입니다.

1. 전용 Google Cloud 프로젝트·서비스 계정·키 발급과 키 보관·회전·폐기 담당자
2. 아카이브 폴더와 관리 시트를 그 계정에 **뷰어로만** 공유(조직의 외부 공유 정책 확인 포함)
3. 비공개 설정 입력: 폴더 ID, 시트 ID, 시트 탭 이름, 계정 이메일·개인 키 (공개 저장소·이슈에 기록 금지)
4. 보존·파기와 제출자 식별 정보의 보관 범위(#142), 열람 역할 확대 여부(#143)
5. DB 표 추가의 운영 적용(백업·복구 확인 포함, [#280](https://github.com/Human-Renaissance-Academy/hra/issues/280)의 변경 게이트)
6. 운영 첫 dry-run 실행, 연결 계획 검토, apply, 기능 활성화
7. 실제 환경 확인: `alt=media` 응답이 redirect 없이 오는지, 시트의 칩·메모·날짜·버전상태 표기가 위 규칙과 맞는지, 대용량 상한(현재 200MiB)

[#268](https://github.com/Human-Renaissance-Academy/hra/issues/268)의 Private Blob 검증은 별도 범위이며 이 기능은 Blob을 쓰지 않습니다. [#621](https://github.com/Human-Renaissance-Academy/hra/issues/621)의 20기 주차별 수업 안내와도 저장·인가·상태를 섞지 않습니다.

## 실제 연결 사전 점검

`scripts/ops/academic-archive-preflight.mjs`는 **합성 자료만 담은 QA 폴더·시트**로 실제 Google 연결을 확인합니다. 운영 아카이브나 학생 자료를 대상으로 실행하지 않습니다. 아직 실행한 적이 없으며 아래 절차 중 Google 쪽 작업은 운영자가 합니다.

### 준비 (운영자)

1. 전용 Google Cloud 프로젝트에서 Drive API, Sheets API, IAM Service Account Credentials API(`iamcredentials.googleapis.com`)를 사용 설정하고 전용 서비스 계정을 만듭니다. 프로젝트 IAM 역할은 부여하지 않습니다.
2. 합성 폴더를 만들고 개인정보 없는 작은 파일 두 개 이상을 올립니다(Google 문서 형식이 아닌 PDF 등, 각 10MiB 이하).
3. 새 시트에 [합성 CSV](academic-drive-archive-preflight-sheet.csv)를 가져옵니다. 시트 파일은 **합성 폴더 밖**에 둡니다.
    - `합성파일A_링크로_교체`·`합성파일B_링크로_교체`를 2번 파일의 링크로 바꿉니다.
    - 한 행 이상의 `제출자`를 사용자 칩으로 바꿉니다(`@` 입력 후 QA 시험 계정 선택). 실제 학생·개인 주소를 쓰지 않습니다.
    - 그 셀에 메모 `원본 메일 제출자 표시명: 합성학생`을 답니다. CSV 가져오기로는 칩과 메모가 만들어지지 않습니다.
4. 폴더와 시트를 서비스 계정 이메일에 **뷰어로만** 공유합니다. 링크 공개나 다른 대상 공유는 하지 않습니다.
5. 공유하지 않는 합성 파일 하나를 폴더 밖에 따로 만들고 ID를 적어 둡니다. ID가 틀려도 '없음'으로 보이므로 주소창에서 그대로 복사합니다.

### 키 없는 단기 토큰

실행하는 사람에게 그 서비스 계정에 대한 `roles/iam.serviceAccountTokenCreator`를 부여합니다([가장 사용 안내](https://docs.cloud.google.com/docs/authentication/use-service-account-impersonation)). Drive·Sheets는 `cloud-platform` scope 토큰을 받지 않으므로 scope를 지정할 수 있는 [`generateAccessToken`](https://docs.cloud.google.com/iam/docs/reference/credentials/rest/v1/projects.serviceAccounts/generateAccessToken)으로 발급합니다. `drive.readonly`는 Drive [`files.get`](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/get)과 [`spreadsheets.get`](https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/get)에 모두 허용됩니다. `gcloud auth print-access-token`의 [공식 참조](https://docs.cloud.google.com/sdk/gcloud/reference/auth/print-access-token)에는 `--scopes`가 없어 이 절차는 그 옵션에 의존하지 않습니다.

```bash
SA="<서비스 계정 이메일>"
export HRA_ARCHIVE_PREFLIGHT_ACCESS_TOKEN="$(
  curl -sS --fail -X POST \
    -H @<(printf 'Authorization: Bearer %s' "$(gcloud auth print-access-token)") \
    -H "Content-Type: application/json" \
    -d '{"scope":["https://www.googleapis.com/auth/drive.readonly"],"lifetime":"600s"}' \
    "https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${SA}:generateAccessToken" |
  node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).accessToken'
)"
```

`-H @<(…)`는 사용자 토큰이 프로세스 목록(`ps`)에 보이지 않게 합니다(bash). `set -x`가 켜져 있으면 먼저 끕니다. 점검이 끝나면 `unset HRA_ARCHIVE_PREFLIGHT_ACCESS_TOKEN` 하고, 더 점검할 일이 없으면 부여한 `roles/iam.serviceAccountTokenCreator`를 제거합니다.

키를 이미 발급했다면 토큰 대신 `HRA_ARCHIVE_PREFLIGHT_CLIENT_EMAIL`과 `HRA_ARCHIVE_PREFLIGHT_PRIVATE_KEY`를 씁니다. 두 방식을 함께 설정하면 거부합니다. 값은 셸 기록·`.env` 파일·저장소·이슈에 남기지 않습니다.

### 실행

`HRA_ARCHIVE_PREFLIGHT_FOLDER_ID`, `_SHEET_ID`, `_SHEET_TITLE`, `_OUTSIDE_FILE_ID`를 설정합니다. 폴더에 올린 파일의 로컬 `sha256sum` 값을 `_EXPECTED_SHA256`에 넣으면 업로드 원본까지 대조합니다(선택).

```bash
node scripts/ops/academic-archive-preflight.mjs            # 설정 유무만 확인, 네트워크 없음
node scripts/ops/academic-archive-preflight.mjs --connect  # 실제 읽기
```

`VERCEL`, `VERCEL_ENV`, `DATABASE_URL`, `HRA_TEST_DATABASE_URL` 중 하나라도 있으면 실행을 거부합니다. 출력은 검사 이름·코드·개수뿐이며 종료 코드는 통과 0, 검사 실패 1, 거부·설정 부족 2입니다.

| 검사 | 통과 조건 |
| --- | --- |
| `drive_list` | 파일 2개 이상을 2쪽 이상으로 나눠 읽음 |
| `sheet_read` | 실제 공급자로 행을 나눠 읽고 사용자 칩·메모·폴더 파일 링크를 확인 |
| `download_sha256` | 내려받은 내용의 SHA-256이 Drive 값(선택: 로컬 값)과 일치 |
| `unshared_file_denied` | 공유하지 않은 파일을 Google이 403·404로 거부 |
| `outside_folder_rejected` | 계정이 읽을 수 있는 폴더 밖 시트를 앱이 `OUTSIDE_FOLDER`로 거부 |

### 공유 해제 확인

`--connect`가 `preflight=PASS`인 것을 확인한 뒤, 운영자가 폴더와 시트의 서비스 계정 공유를 제거하고 **같은 명령을 다시 실행**합니다. 반영에는 시간이 걸릴 수 있습니다. 기대 결과는 `drive_list status=FAIL code=NOT_ENOUGH_FILES files=0`(또는 `NOT_FOUND`·`PERMISSION_DENIED`), `sheet_read status=FAIL code=PERMISSION_DENIED`(또는 `NOT_FOUND`), `preflight=FAIL`입니다. 점검 후 토큰 변수를 지우고 임시 키가 있으면 폐기합니다.
