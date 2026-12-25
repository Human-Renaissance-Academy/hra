/**
 * Vercel ignoreCommand: 웹 결과가 달라지지 않는 배포의 빌드를 생략합니다(#665).
 *
 * - 종료 코드 0은 빌드 생략, 1은 빌드 진행입니다. 불확실하면 항상 빌드합니다.
 * - 생략 대상(모바일·문서 전용)은 필수 CI와 같은 허용 목록(detect-ci-scope.mjs)을 씁니다.
 * - 새 브랜치의 첫 Preview에는 직전 배포 SHA가 없으므로 공식 main과의 공통 조상에서 비교합니다.
 * - 직전 Preview가 있으면 이력이 끊겨도 그 배포와 직접 비교해 브랜치 주소에 옛 화면이 남지 않게 합니다.
 */
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { classifyWebCiPaths } from "./detect-ci-scope.mjs";

const SHA = /^[a-f0-9]{40}$/i;
// 공개 저장소이므로 자격정보 없이 읽습니다. Fork Preview도 공식 main과 비교합니다.
const OFFICIAL_REPOSITORY = "https://github.com/Human-Renaissance-Academy/hra.git";
const BASE_REF = "refs/hra/vercel-ignore-base";

const build = (reason) => ({ skip: false, reason });

/** 비대화형 Git 실행입니다. 실패·시간 초과는 null이며 원문 오류는 출력하지 않습니다. */
function runGit(cwd, args) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    timeout: 30_000,
    maxBuffer: 4 * 1024 * 1024,
    // 공개 저장소 읽기라 입력이 필요 없습니다. 인증을 물으면 바로 실패하고 빌드합니다.
    stdio: ["ignore", "pipe", "ignore"],
  });
  return result.status === 0 ? result.stdout : null;
}

/** 두 커밋의 변경 경로를 분류합니다. rename은 삭제·추가로 풀어 웹 파일 이동도 감지합니다. */
function compare(git, from, to, basis) {
  const out = git(["diff", "--no-renames", "--name-only", "-z", from, to, "--"]);
  if (!out || !out.endsWith("\0")) return build("비교 결과 없음");
  const { web } = classifyWebCiPaths(out.slice(0, -1).split("\0"));
  return web
    ? build(`웹 영향 가능 변경(${basis})`)
    : { skip: true, reason: `모바일·문서 전용 변경(${basis})` };
}

/** 배포 환경값과 Git 이력만으로 생략 여부를 정합니다. 테스트는 repository에 로컬 저장소를 넘깁니다. */
export function decideVercelBuild({ env, cwd = process.cwd(), repository = OFFICIAL_REPOSITORY }) {
  const git = (args) => runGit(cwd, args);
  const current = env.VERCEL_GIT_COMMIT_SHA ?? "";
  const previous = env.VERCEL_GIT_PREVIOUS_SHA ?? "";
  if (!SHA.test(current)) return build("배포 커밋 확인 불가");
  // 같은 커밋의 재배포는 사람이 의도한 실행이므로 생략하지 않습니다.
  if (previous === current) return build("같은 커밋 재배포");

  // 1) 직전 성공 배포가 현재 커밋의 조상이면 그 사이의 변경만 봅니다.
  if (SHA.test(previous) && git(["merge-base", "--is-ancestor", previous, current]) !== null)
    return compare(git, previous, current, "직전 배포 기준");

  // 2) Production은 비교 기준이 없거나 이력이 끊기면 항상 빌드합니다.
  if (env.VERCEL_ENV !== "preview") return build("비교 기준 없음");

  // 3) 강제 푸시 등으로 이력이 끊긴 Preview는 직전 배포의 파일 상태와 직접 비교합니다.
  // main과 비교하면 되돌린 웹 변경이 가려져 브랜치 주소에 옛 화면이 남을 수 있습니다.
  if (previous !== "") {
    if (!SHA.test(previous)) return build("직전 배포 확인 불가");
    if (git(["fetch", "--quiet", "--no-tags", "--depth=1", repository, previous]) === null)
      return build("직전 배포 조회 실패");
    return compare(git, previous, current, "직전 배포 기준");
  }

  // 4) 첫 Preview는 main과의 공통 조상에서 브랜치 전체 변경을 봅니다.
  // 얕은 복제에서 공통 조상을 찾지 못하면 빌드합니다.
  const refspec = `+refs/heads/main:${BASE_REF}`;
  if (git(["fetch", "--quiet", "--no-tags", "--depth=100", repository, refspec]) === null)
    return build("main 조회 실패");
  const base = git(["merge-base", BASE_REF, current])?.trim() ?? "";
  if (!SHA.test(base)) return build("공통 조상 없음");
  return compare(git, base, current, "main 기준");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let result = build("판별 오류");
  try {
    result = decideVercelBuild({
      env: {
        VERCEL_ENV: process.env.VERCEL_ENV,
        VERCEL_GIT_COMMIT_SHA: process.env.VERCEL_GIT_COMMIT_SHA,
        VERCEL_GIT_PREVIOUS_SHA: process.env.VERCEL_GIT_PREVIOUS_SHA,
      },
    });
  } catch {
    // 예상하지 못한 오류도 빌드로 처리하며 경로·환경값을 출력하지 않습니다.
  }
  console.log(`${result.skip ? "웹 빌드 생략" : "웹 빌드 진행"}: ${result.reason}`);
  process.exitCode = result.skip ? 0 : 1;
}
