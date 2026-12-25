# 합성 데이터 실습 환경 — 로그인과 접근 제한 재현하기

운영 자격 증명이나 실제 회원·학사 자료 없이, 내 컴퓨터에서 공개 화면·개발 로그인·보호 자료의 허용과 거부를 확인합니다. 먼저 [코드 받아오기](clone-and-setup.md)의 `npm ci`까지 마칩니다. `.env`는 만들지 않습니다.

## 운영 환경과 어떻게 다른가

| 항목 | 실습 환경 |
| --- | --- |
| DB | 실행할 때 새로 만드는 임시 PostgreSQL. TCP를 열지 않고, 종료하면 삭제합니다. |
| 데이터·계정 | 저장소에 있는 합성 값(`@practice.invalid`) |
| 파일 저장소 | 실제 Blob 대신 고정 합성 PDF. **업로드는 동작하지 않습니다.** |
| 로그인 | 비밀번호 로그인만. 구글·카카오 로그인은 꺼져 있습니다. |
| 접속 | 이 컴퓨터(`localhost`)에서만 |

DB 주소를 입력받지 않으며, `.env` 계열 파일이 있는 폴더에서는 실행을 거부합니다. 담당자에게 받을 키나 유료 서비스는 없습니다. 실습 비밀번호는 공개된 값이므로 다른 곳에서 쓰지 않습니다.

## 1. PostgreSQL 준비하기

PostgreSQL 프로그램만 있으면 됩니다. 별도 DB나 계정을 만들지 않습니다.

### Windows

Windows에서는 **WSL2의 Ubuntu 터미널**을 사용합니다. PowerShell·Git Bash에서의 직접 실행은 지원하지 않습니다. [Microsoft의 WSL 설치 안내](https://learn.microsoft.com/windows/wsl/install)에 따라 Ubuntu를 설치한 뒤, Ubuntu 안에 Node 24를 준비하고 저장소를 Ubuntu 홈 폴더(`~/projects` 등)에 Clone합니다. `/mnt/c` 아래의 폴더는 권한 문제와 느린 속도 때문에 쓰지 않습니다. 이후 Linux 절차를 따릅니다.

### Linux (WSL2 Ubuntu 포함)

```bash
sudo apt-get update
sudo apt-get install -y postgresql
ls /usr/lib/postgresql          # 설치된 버전 번호 확인
export HRA_TEST_PG_BIN=/usr/lib/postgresql/16/bin   # 확인한 번호로 바꿉니다
```

### macOS

[Homebrew](https://brew.sh/)를 사용합니다.

```bash
brew install postgresql@16
export HRA_TEST_PG_BIN="$(brew --prefix postgresql@16)/bin"
```

`export`는 그 터미널에만 적용됩니다. 새 터미널에서는 다시 실행합니다.

## 2. 먼저 자동 확인하기

저장소 폴더에서 실행합니다. 첫 실행은 화면을 컴파일하므로 몇 분 걸릴 수 있습니다.

```bash
node scripts/practice.mjs --check
```

각 줄이 `통과`이고 마지막에 `접근 경로 확인을 모두 통과했습니다.`가 나오면 준비가 끝났습니다. 확인 뒤 서버와 DB는 자동으로 정리됩니다.

## 3. 브라우저에서 직접 확인하기

```bash
node scripts/practice.mjs
```

실행 중에는 저장소 폴더에 `.env` 계열 파일을 만들지 않습니다. 실행을 시작할 때만 검사하므로, 도중에 만든 파일은 `next dev`가 읽어 그 안의 실제 값이 실습 서버에 섞일 수 있습니다.

`실습 서버:` 안내가 나오면 출력된 주소를 엽니다. 반드시 `127.0.0.1`이 아닌 **`localhost` 주소**를 사용합니다. 주소가 섞이면 로그인이 유지되지 않습니다. 3000번 포트를 사용 중이면 `node scripts/practice.mjs --port 3100`처럼 지정합니다.

1. **공개 화면**: `/`, `/notices`, `/faculty`, `/recruitment`에서 합성 항목을 확인합니다.
2. **거부**: 로그인하지 않고 `/resources`를 열면 `/login`으로 이동합니다. 소셜 로그인이 없다는 안내는 정상입니다.
3. **개발 로그인**: `/admin/login?callbackUrl=/mypage`에서 아래 계정으로 로그인합니다. 이 화면은 실습에서 모든 역할의 비밀번호 로그인에 씁니다.
4. **허용과 거부**: 터미널에 출력된 보호 자료 주소를 엽니다. 계정을 바꿀 때는 시크릿 창을 새로 열면 편합니다.

계정 비밀번호는 모두 `practice-only-password`입니다.

| 계정 | 역할 | 기수 |
| --- | --- | --- |
| `pending@practice.invalid` | 승인 대기 | 없음 |
| `member@practice.invalid` | 회원 | 실습 1기 |
| `faculty@practice.invalid` | 교수 | 없음 |
| `admin@practice.invalid` | 관리자 | 없음 |

| 보호 자료 | 비로그인 | 승인 대기 | 회원 | 교수·관리자 |
| --- | --- | --- | --- | --- |
| 회원용 강의자료 | `/login` 이동 | `/pending` 이동 | 내려받기 | 내려받기 |
| 교수용 강의자료 | `/login` 이동 | `/pending` 이동 | 404 | 내려받기 |
| 1기 주차별 텍스트 첨부 | `/login` 이동 | `/pending` 이동 | 내려받기 | 내려받기 |
| 2기 주차별 텍스트 첨부 | `/login` 이동 | `/pending` 이동 | 404 | 내려받기 |

회원의 404는 오류가 아니라 정상 거부입니다. 권한이 없는 자료의 존재를 알려 주지 않습니다. 기준은 [자료실 조회 권한](../resource-access-policy.md)을 봅니다. 회원으로 `/admin`을 열면 접근이 거부되는 것도 확인합니다.

이 상태에서 `src/`의 화면을 고치면 바로 반영됩니다. 학사관리 기능은 켜지 않습니다.

## 4. 종료와 정리

`Ctrl + C`를 누르면 서버와 임시 DB가 종료되고 데이터가 삭제됩니다. 다음 실행은 처음 상태에서 시작합니다.

- `next dev`가 `AGENTS.md`에 안내 문단을 자동으로 고쳐 쓸 수 있습니다. `git status`에 보이고 직접 수정한 적이 없다면 `git restore AGENTS.md`로 되돌리고 커밋에 넣지 않습니다.

### 강제 종료한 경우

터미널을 강제로 닫았거나 실행기를 `kill -9`로 끝냈다면 정리가 실행되지 않습니다. 따로 분리해 띄운 `next dev`가 남아 포트를 계속 잡거나, 임시 PostgreSQL과 폴더가 남을 수 있습니다.

1. 포트를 잡은 프로세스를 확인합니다. `--port`를 지정했다면 그 번호를 씁니다. 이 저장소 폴더에서 띄운 실습 서버가 맞는지 확인한 뒤에만 종료합니다.

   ```bash
   lsof -nP -iTCP:3000 -sTCP:LISTEN   # PID 확인 (lsof가 없는 Linux는 ss -ltnp)
   ps -o pid,ppid,pgid,command -p <PID>
   kill <PID>
   ```

2. 남은 임시 폴더를 확인합니다. 이 이름은 자료 접근 QA와 함께 쓰므로, **다른 터미널에서 실습 서버나 QA가 실행 중이면 그 폴더를 지우지 않습니다.** 먼저 모두 정상 종료한 뒤 남은 폴더만 정리합니다.

   ```bash
   ls -ld "${TMPDIR:-/tmp}"/hra-resource-http-*   # 만든 시각으로 내 실행을 구분합니다
   "$HRA_TEST_PG_BIN/pg_ctl" -D <위에서 확인한 폴더>/data -m immediate stop
   rm -rf <위에서 확인한 폴더>
   ```

## 막힐 때

| 증상 | 확인할 것 |
| --- | --- |
| `.env 파일이 있는 폴더에서는…` | 파일을 저장소 밖으로 옮기거나, 실습용으로 새 폴더에 Clone합니다. |
| `HRA_TEST_PG_BIN에 …` | `ls "$HRA_TEST_PG_BIN"`에 `initdb`와 `psql`이 있는지 확인합니다. |
| 포트를 사용 중 | `--port`로 다른 번호를 지정합니다. |
| 서버를 시작하지 못함 | 같은 폴더에서 다른 `npm run dev`가 실행 중인지 확인합니다. |
| 그 밖의 준비 실패 | `node --version`(24 계열), `npm ci` 성공 여부, 관리자(root)가 아닌 계정인지 확인합니다. |

해결되지 않아도 참여할 수 있습니다. 설치 없이 [GitHub 웹에서 문서 기여](../contributing/fork-pr.md)를 먼저 하고, 운영체제·Node 버전·실행한 명령·출력 메시지를 이슈 [#660](https://github.com/Human-Renaissance-Academy/hra/issues/660)에 남겨 주세요.

## 환경별 검증 결과

| 환경 | 결과 |
| --- | --- |
| Linux — WSL2 Ubuntu 24.04(arm64), Node 24.24, PostgreSQL 16.16 | 2026-12-25 확인. 자동 확인과 headless Chromium의 공개 화면·개발 로그인·자료 목록, `Ctrl + C` 정리를 검증했습니다. PostgreSQL과 일부 라이브러리는 관리자 권한 없이 압축을 푼 배포판 패키지를 사용해 위 `apt-get install` 단계 자체는 확인하지 않았습니다. |
| Windows — 새 WSL2 설치, Windows 브라우저에서 접속 | 미확인 |
| macOS | 미확인 |

새 환경에서 따라 해 본 사람은 날짜·버전·결과를 이 표에 추가하는 PR을 보내 주세요.
