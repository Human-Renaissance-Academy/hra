# 과거 과제 Drive 아카이브 설계 (비활성)

[#164](https://github.com/Human-Renaissance-Academy/hra/issues/164)의 2026-12-27 운영자 결정에 따라, 비공개 Drive와 관리 시트에 정리된 16~20기 과거 과제를 **읽기 전용**으로 활용합니다. 원본을 Blob으로 복제하지 않습니다.

**현재 상태:** 계약·정규화·공급자 코드, 합성 시험, 운영자용 아래 "실제 연결 사전 점검" 명령만 있습니다. DB 표, 화면, API 경로, 앱의 환경변수 읽기는 없고 실제 Google 접속은 한 번도 하지 않았습니다. 운영에서 사용하는 기능이 아닙니다.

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
| `preflight.ts` | 합성 폴더·시트의 실제 연결 사전 점검 | 1 |
| repository, application-service, authorization, dry-run planner | 저장, 동기화, 인가 | 2 |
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
- Google 문서 형식 링크(`docs.google.com`, `rtpof=true` 제외)는 원본 파일이 아니므로 `EXTERNAL_LINK`입니다. 파일 링크가 여러 개면 어느 파일인지 정하지 않아 `driveFileId`는 비우고 `availability` 값은 `MISSING`이 됩니다. 다만 파일이 없다는 뜻의 `NO_DRIVE_FILE` 표시는 붙이지 않고 `MULTIPLE_FILE_LINKS`로 표시해 사람이 고를 때까지 검토 대상으로 둡니다. 메일 열의 `-`·`없음`은 메일 근거로 보지 않습니다.
- 완전 중복 행, 키 충돌, 한 파일을 여러 행이 가리키는 경우를 각각 표시합니다. 내용 동일성은 이름·크기가 아니라 파일 ID와 MD5/SHA-256으로 판정합니다.

## 다운로드 검증 계약

- `openFile`은 호출자가 넘긴 승인 당시 값(SHA-256, MD5, revision) 중 있는 것을 모두 현재 메타데이터와 대조하고, 하나라도 다르면 본문을 요청하지 않고 `CHANGED`입니다.
- 전송 중에는 크기와 Drive가 알려준 SHA-256·MD5를 모두 계산해 대조합니다.
- **검증 한계:** Drive가 해시를 주지 않는 파일은 크기(와 호출자가 넘긴 revision)만 확인하므로 같은 크기의 다른 내용은 발견하지 못합니다. 해시는 Drive의 메타데이터와 비교하는 것이며 원본 메일 첨부와의 일치를 보증하지 않습니다.
- 이동·삭제·권한 철회는 요청마다 다시 확인합니다. 다만 폴더 공유만 해제하면 목록 요청은 오류가 아니라 빈 결과가 될 수 있으므로, 빈 목록을 삭제로 해석해 이력을 지우지 않습니다.

## 2단계 데이터 모델 제안

아직 만들지 않습니다. 적용은 [DB 변경 절차](database-change-procedure.md)를 따르며 운영 적용은 별도 승인입니다.

| 표 | 주요 열 | 제약 |
| --- | --- | --- |
| `archive_items` | ID, 출처 유형, `source_key`, `drive_file_id`, revision, MD5/SHA-256, 형식·크기, 기수, 수업일, 과제명, 원 제출일, 등록 시각, 개인/조 구분·확인 상태, 최종/이전, 접근 가능 상태, `content_hash`, 연결 승인 상태 | `(source_key, drive_file_id)` 유일, NULL도 같은 값으로 취급 |
| `archive_item_students` | 항목, 학적(`cohort_enrollments`), 확인한 승인자·시각 | 승인자의 명시 입력만. 이메일·이름 자동 연결 금지 |
| `archive_access_log` | 승인자, 항목 ID, 행위, 결과, 시각 | 추가 전용. 파일명·이메일·Drive ID·URL 저장 금지 |

- 제출자 이메일·표시명은 미연결 검토에 필요한 동안만 두며 보존 기간은 [#142](https://github.com/Human-Renaissance-Academy/hra/issues/142)에서 정합니다. 메일 제목·링크 원문은 저장하지 않고 존재 여부만 남깁니다.
- 동기화는 승인자의 수동 실행이며 dry-run은 쓰기 0건입니다. 결과는 새 항목·변경·중복·이전 버전·미연결·원본 누락·권한 철회·검토 필요로 분류합니다. 반복 실행은 중복을 만들지 않고 시트에서 사라진 행의 이력을 자동 삭제하지 않습니다.
- Drive는 삭제와 권한 철회를 모두 404로 돌려줄 수 있습니다. 둘을 단정하지 않고 '접근 불가'로 기록합니다.
- apply는 합성 환경에서만 검증합니다. 운영은 별도 승인과 검토된 연결 계획이 없으면 거부합니다.

## 인가 규칙 (2·3단계)

- 1차 범위는 `ACADEMIC_APPROVER_USER_ID`로 지정한 학사 승인자의 읽기 전용입니다(기존 `requireAcademicApprover` 재사용, 요청마다 확인).
- 홈페이지 `ADMIN`, `FACULTY` 역할, 어드바이저·조교 배정([#143](https://github.com/Human-Renaissance-Academy/hra/issues/143))만으로는 권한이 생기지 않습니다. 비로그인·`PENDING`·철회 계정은 거부합니다.
- 학생·교수 공개는 기본 비활성이며 별도 정책 결정 전에는 구현하지 않습니다.
- 다운로드는 인증 → 내부 ID 검증 → 객체 인가 → 감사 → 공급자 재확인 → 스트리밍 순서입니다. 클라이언트에게 Drive ID·URL을 받지도 보내지도 않습니다. 응답은 [제출 파일 다운로드](academic-submission-files.md)와 같은 `attachment`, `private, no-store`, `nosniff` 원칙을 씁니다.
- 기능 플래그는 `ACADEMIC_ARCHIVE_ENABLED`(제안, 기본 비활성)입니다.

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
