/**
 * 과거 과제 아카이브 E2E 실행기입니다. QA 격리 환경(qa/)에 가짜 Google 전송 계층만 더합니다.
 *
 *   npm run build && node tests/support/qa-archive-run.mjs
 *
 * HRA_ARCHIVE_SCREENS를 주면 합성 데이터 화면을 그 폴더에 저장합니다.
 */
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { runInQaEnvironment } from "./qa/command.mjs";
import { repository } from "./qa/environment.mjs";

// 기본은 아카이브 시험이며, `-- env 이름=값 ...`처럼 다른 명령을 줄 수 있습니다(QA 실행기와 같은 방식).
const separator = process.argv.indexOf("--");
const command =
  separator < 0
    ? ["npx", "--no-install", "playwright", "test", "-c", "tests/e2e-archive/playwright.config.ts"]
    : process.argv.slice(separator + 1);

await runInQaEnvironment({
  command,
  start: {
    preloads: [pathToFileURL(join(repository, "tests/support/qa-archive-preload.mjs")).href],
  },
  environmentFor: () => ({ HRA_ARCHIVE_SCREENS: process.env.HRA_ARCHIVE_SCREENS ?? "" }),
});
