// Vercel: 0은 빌드 생략, 1은 빌드 진행. 불확실하면 빌드한다.
import { spawnSync } from "node:child_process";

const git = (...args) => spawnSync("git", args, { encoding: "utf8" });
const previous = process.env.VERCEL_GIT_PREVIOUS_SHA ?? "";
const current = process.env.VERCEL_GIT_COMMIT_SHA ?? "";
const sha = /^[a-f0-9]{40}$/i;

// 수동 배포, 최초 배포, 누락된 비교 기준 및 강제 푸시는 생략하지 않는다.
if (!sha.test(previous) || !sha.test(current) || previous === current) process.exit(1);
if (git("merge-base", "--is-ancestor", previous, current).status !== 0) process.exit(1);

// rename을 삭제/추가로 처리하여 웹 파일 이동도 감지한다.
const diff = git("diff", "--no-renames", "--name-only", "-z", previous, current);
if (diff.status !== 0 || !diff.stdout) process.exit(1);
const paths = diff.stdout.split("\0").filter(Boolean);
// 독립 모바일 프로젝트만 제외한다. 공유 계약, 루트 lockfile 및 모든 미분류 파일은 빌드한다.
const skip = paths.length > 0 && paths.every((path) => path.startsWith("apps/mobile/"));
console.log(skip ? "모바일 전용 변경: 웹 빌드 생략" : "웹 영향 가능 변경: 빌드 진행");
process.exit(skip ? 0 : 1);
