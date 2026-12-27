/**
 * 격리 QA 환경에서 웹 브라우저 매트릭스를 실행합니다.
 *
 *   npm run build && HRA_TEST_PG_BIN=<bin> node tests/support/qa-web-run.mjs [playwright test 인자...]
 *
 * qa/run.mjs는 부모 환경을 전달하지 않으므로 브라우저 실행에 필요한 값만 `env`로 넘깁니다.
 */
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const support = dirname(fileURLToPath(import.meta.url));
const passThrough = [
  "LD_LIBRARY_PATH",
  "PLAYWRIGHT_BROWSERS_PATH",
  "PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS",
  "HRA_QA_WEBKIT_LIBS",
  "HRA_QA_EDGE",
  "XDG_DATA_HOME",
]
  .filter((name) => process.env[name])
  .map((name) => `${name}=${process.env[name]}`);
// 환경에서 locale이 빠지면 Linux Chromium이 한글 내려받기 파일명을 "download"로 바꿉니다.
passThrough.push(`LC_ALL=${process.env.LC_ALL || "C.UTF-8"}`);

const child = spawn(
  process.execPath,
  [
    join(support, "qa/run.mjs"),
    "--",
    "env",
    ...passThrough,
    "npx",
    "--no-install",
    "playwright",
    "test",
    "-c",
    "playwright.qa.config.ts",
    ...process.argv.slice(2),
  ],
  { stdio: "inherit" },
);
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => child.kill(signal));
child.once("exit", (code) => (process.exitCode = code ?? 1));
