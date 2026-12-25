# Fork로 첫 Pull Request 보내기

GitHub 계정과 인증한 이메일을 준비합니다. 겨울합숙에서는 학생 각자의 **Fork → 작업 Branch → Pull Request(PR) → 동료 리뷰**를 기본으로 사용합니다. GitHub 저장소는 공개되어 있고 최종 승인과 병합은 HRA Maintainer가 맡습니다. GitHub 쓰기 권한과 HRA 홈페이지 회원·관리자 권한은 별개입니다.

## 1. 첫 Fork 만들기

[HRA 공식 저장소](https://github.com/Human-Renaissance-Academy/hra)에서 **Fork → Create fork**를 누르고 Owner에 본인 계정을 선택합니다. 화면에 `본인계정/hra`와 원본 저장소 표시가 보이면 성공입니다. Fork는 GitHub에 있는 내 복사본이고, Clone은 저장소를 내 컴퓨터에 복제하는 작업입니다.

```mermaid
flowchart TD
    U["공식 저장소 main"] -->|Fork와 동기화| F["개인 Fork main"]
    F -->|Clone과 Fetch| L["로컬 main"]
    L -->|작업 브랜치 만들기| B["로컬 작업 브랜치"]
    B -->|Commit 후 Push| H["개인 Fork 작업 브랜치"]
    H -->|Pull Request| R["동료 리뷰와 CI"]
    R -->|Maintainer가 병합| U
```

다른 학생의 변경도 같은 경로로 공식 `main`에 들어옵니다. 그다음 각자 Fork와 로컬 코드를 동기화해서 팀의 결과를 받아옵니다. 로컬에서 `origin`은 내 Fork, `upstream`은 원본 HRA를 가리키는 원격 저장소 별칭입니다.

## 2. 작업 브랜치와 첫 변경 만들기

[작업 난이도](tasks-by-level.md)를 살펴보고 [열린 이슈](https://github.com/Human-Renaissance-Academy/hra/issues)에서 작업이 겹치지 않는지 확인합니다. 예를 들어 현재 경로와 다른 문서 링크 하나를 고른 뒤 “링크를 열면 지금 존재하는 안내가 나온다”를 완료 조건으로 씁니다. 실제로 수정할 문제가 없다면 개인 Fork 안에서만 연습합니다.

| 사용할 도구 | 따라 하기 |
| --- | --- |
| **GitHub 웹** | Fork에서 브랜치 선택 메뉴를 열어 `main` 기준으로 `docs/first-contribution`을 만듭니다. 새 브랜치에서 Markdown 파일의 연필 아이콘을 눌러 수정하고 **Preview**로 확인한 뒤, 현재 작업 브랜치에 **Commit changes** 합니다. |
| **GitHub Desktop** | Windows/macOS에 [GitHub Desktop](https://desktop.github.com/)을 설치하고 본인 계정으로 로그인합니다. **File → Clone repository**에서 본인 Fork를 선택하고, **Current Branch → New Branch**로 작업 브랜치를 만듭니다. 편집기로 수정하고 **Changes**에서 차이를 확인한 다음 **Commit to … → Publish branch**를 누릅니다. |
| **Git CLI** | [코드 받아오기](../getting-started/clone-and-setup.md)에서 Fork를 Clone하고 원격 저장소를 설정합니다. 아래 명령의 파일명과 메시지를 실제 변경에 맞게 조정합니다. |

```bash
git remote -v
git status --short
git switch main
git pull --ff-only origin main
git switch -c docs/first-contribution
# 편집기로 docs/getting-started/glossary.md의 실제 문제 한 곳을 수정합니다.
git diff
git add docs/getting-started/glossary.md
git diff --cached
git commit -m "docs(onboarding): 용어집 설명을 개선한다"
git push -u origin docs/first-contribution
```

`git diff`는 저장한 파일의 변경을 보여 줍니다. `git add`는 다음 커밋에 담을 내용을 스테이징 영역(staging area)으로 옮깁니다. `git diff --cached`에서 선택한 부분을 본 뒤 커밋하면 로컬 이력에 저장되고, Push하면 내 GitHub Fork에 올라갑니다. Windows에서는 Git Bash에서 명령을 실행하세요. 웹 실습에는 로컬 Clone과 Node.js가 필요 없습니다.

## 3. 첫 PR 열고 리뷰받기

1. Fork에서 **Compare & pull request**를 열거나 공식 저장소의 **Pull requests → New pull request → compare across forks**를 선택합니다.
2. **base repository**는 `Human-Renaissance-Academy/hra`, **base**는 `main`, **head repository**는 본인 Fork, **compare**는 작업 브랜치입니다. Desktop의 **Create Pull Request**를 사용해도 웹에서 이 네 값을 확인합니다.
3. Files changed에서 내가 의도한 파일만 달라지는지 확인하고 [HRA PR 양식](workflow.md)의 관련 이슈·변경 내용·검증 결과·배포 영향과 리뷰를 채웁니다. 진행 중에 의견을 받고 싶다면 Draft PR을 만듭니다.
4. 검증을 마치면 **Ready for review**로 전환합니다. 변경 전후 차이와 직접 확인한 결과를 남깁니다. 동일한 브랜치에 수정 커밋을 Push하면 기존 PR에 추가됩니다.
5. **Checks**에서 CI 결과를 보고, 리뷰에 무엇을 고쳤는지 답합니다. 필수 검사와 리뷰 후 Maintainer가 병합합니다. 승인 대기 표시가 있으면 링크를 담당자에게 전달합니다.
6. 문서나 모바일 앱만 바꾼 PR은 웹 Preview 빌드를 생략합니다. Vercel에 새 미리보기 주소가 없어도 오류가 아니며, 다시 빌드하려고 빈 커밋을 올리지 않습니다. 화면 확인이 꼭 필요하면 PR 댓글로 담당자에게 요청합니다.

## 4. Upstream 동기화

웹에서는 **개인 Fork의 main → Sync fork → Update branch**를 사용합니다. 새로운 일을 시작하기 전에 동기화하고, Desktop에서는 이어서 로컬 `main`을 선택해 **Fetch origin → Pull origin**을 합니다. 처음 CLI 브랜치를 만들기 전에도 이 단계로 Fork가 최신인지 확인합니다. CLI로만 작업할 때는 [원격 저장소 설정](../getting-started/clone-and-setup.md) 후 다음 명령을 사용합니다.

```bash
git status --short
git switch main
git fetch upstream
git merge --ff-only upstream/main
git push origin main
```

`--ff-only`가 실패하면 내 `main`에 별도 커밋이 있는지 살펴보고 동료에게 도움을 요청합니다. 보존할 작업을 확인한 뒤 정리합니다. 진행 중인 PR에도 최신 변경이 필요하면 작업 브랜치로 전환해 `git merge main` 후 검사하고 그 브랜치를 다시 Push합니다. `fetch`는 원격 변경을 내려받고, `pull`은 받아온 변경을 현재 브랜치에 통합합니다.

## 5. 동료 코드 리뷰

PR의 **Files changed**를 열어 이슈의 완료 조건과 Diff를 나란히 읽습니다. 문구가 의도대로 바뀌었는지, 검증 결과가 있는지, 링크나 다른 화면에 영향이 있는지 확인합니다. 코드 줄의 **+** 아이콘으로 코멘트를 달고 **Review changes**로 제출합니다.

- 질문 예시. “이 링크는 문서 사이트에서도 열리나요? 확인한 주소를 알려줄 수 있나요?”
- 변경 요청 예시. “문서 사이트에서 이 상대 링크가 404입니다. 현재 경로를 가리키게 수정하고 링크를 다시 열어 주세요.”
- 승인(Approve)은 검토 범위에서 병합을 막는 문제가 없다는 판단입니다. 수정이 필요한 부분은 Request changes와 함께 이유를 적습니다. 권한에 따라 학생의 리뷰는 의견으로 남고 병합 조건을 충족하는 승인은 Maintainer 정책을 따릅니다.

작성자는 코멘트에 수정 내용과 확인 결과를 남기고 재리뷰를 요청합니다. AI에게 관찰할 항목을 물어볼 수 있으며, 남기는 의견은 사람이 실제로 확인합니다.

## 6. 충돌 연습

개인 Fork의 로컬 복제본에서만 연습합니다. Git Bash 또는 macOS/Linux 터미널에서 별도 폴더에 다음 명령을 실행합니다. 원래 작업 디렉터리는 그대로 두고 개인 Fork URL을 입력합니다.

```bash
git clone https://github.com/YOUR-GITHUB-ID/hra.git hra-conflict-lab
cd hra-conflict-lab
git switch -c practice/conflict-a
echo "첫 번째 문장" > practice-conflict.txt
git add practice-conflict.txt
git commit -m "docs(practice): 첫 번째 문장을 기록한다"
git switch main
git switch -c practice/conflict-b
echo "두 번째 문장" > practice-conflict.txt
git add practice-conflict.txt
git commit -m "docs(practice): 두 번째 문장을 기록한다"
git merge practice/conflict-a
```

같은 파일의 서로 다른 변경이 충돌합니다. 편집기에서 `<<<<<<<`, `=======`, `>>>>>>>` 표시를 찾고 두 문장을 어떤 순서로 남길지 결정한 뒤 표시를 지웁니다. `git add practice-conflict.txt`와 `git commit -m "docs(practice): 두 문장을 통합한다"`를 실행하고 `git status`와 파일 내용을 확인합니다. 중단하려면 병합 중에 `git merge --abort`를 실행합니다. 두 실습 브랜치를 Push하지 않습니다.

## 7. CI 실패 해결 연습

개인 Fork의 학습 브랜치에서만 실습합니다. [Checks 안내](build-and-deploy-safety.md)를 먼저 읽고, 설치된 프로젝트에서 아래와 같이 문법 검사 실패를 재현합니다. 임시 파일은 브랜치 밖 운영 코드나 기존 테스트를 수정하지 않습니다.

```bash
git switch -c practice/local-check
echo 'const title = ;' > hra-practice-check.mjs
node --check hra-practice-check.mjs
# 편집기로 위 한 줄을 const title = "HRA"; 로 바꿉니다.
node --check hra-practice-check.mjs
```

개인 Fork의 Actions를 사용할 수 있다면 `.github/workflows/student-ci-lab.yml`을 `practice/local-check` 브랜치에만 추가합니다. 공식 HRA가 쓰는 것과 동일한 checkout·Node Action의 고정 버전을 사용합니다.

```yaml
name: Student CI practice
on:
  push:
    branches: [practice/local-check]
permissions:
  contents: read
jobs:
  check:
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262
        with:
          persist-credentials: false
      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020
        with:
          node-version-file: .nvmrc
      - run: node --check hra-practice-check.mjs
```

GitHub 웹에서 본인 Fork의 연습 브랜치에 워크플로와 오류가 있는 연습 파일을 커밋하고 Actions 탭에서 실패를 읽습니다. 파일의 오류를 같은 브랜치에서 수정해 성공을 관찰합니다. Fork의 Actions 사용 조건을 먼저 확인하고, 사용하기 어려우면 위 로컬 검사 결과를 비교합니다. 공식 저장소에는 연습 브랜치의 PR을 열지 않습니다.

 실제 HRA PR에 실패가 나면 **Checks → 실패한 job → 첫 오류가 있는 step**을 읽습니다. 개인정보와 비밀값을 지운 로그로 AI에 원인 후보를 묻고, 지목된 파일과 명령을 직접 확인합니다. 코드 수정 후 같은 검사를 재실행하고 수정 커밋을 Push합니다.

## 8. 변경 되돌리기

별도 개인 연습 브랜치에서 연습용 Markdown 변경을 커밋한 후 `git log -1 --oneline`으로 내용을 확인합니다. 바로 전 커밋을 취소하는 연습이라면 `git revert --no-edit HEAD`를 실행합니다. `git log -2 --oneline`으로 원래 커밋과 취소 커밋이 모두 남는지 보고, 파일 내용과 다음 검사를 확인합니다. 공유 이력에서 Revert는 이전 변경을 상쇄하는 새 커밋을 만든다는 데 의미가 있습니다. 실제 HRA 변경을 돌릴 때는 Maintainer와 후속 변경 영향 및 회귀 검사 범위를 확인하고 별도 PR로 제출합니다.

## 학습 완료 확인

- [ ] 공식 저장소, 개인 Fork, 로컬 저장소의 위치를 각각 설명할 수 있다.
- [ ] 내 브랜치의 Diff와 테스트 결과를 설명하고 동료 PR에 검토 의견을 남길 수 있다.
- [ ] 다른 학생의 변경을 동기화하고 충돌·실패·되돌리기를 개인 환경에서 연습했다.

다음 단계는 [AI 에이전트 활용](ai-tools.md)과 [요구사항부터 배포까지](software-engineering.md)입니다. 명령의 뜻은 [용어집](../getting-started/glossary.md)을 참고하세요.
