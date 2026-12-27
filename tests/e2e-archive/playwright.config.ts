/**
 * 과거 과제 아카이브 전용 Playwright 설정입니다. 기본 E2E(tests/e2e)에는 포함되지 않습니다.
 * `node tests/support/qa-archive-run.mjs`로 실행합니다.
 */
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.mts",
  workers: 1,
  retries: 0,
  timeout: 180_000,
  expect: { timeout: 15_000 },
  reporter: "list",
  outputDir: `${process.env.TMPDIR ?? "/tmp"}/hra-qa-archive-results`,
  use: { trace: "off", screenshot: "off", video: "off" },
});
