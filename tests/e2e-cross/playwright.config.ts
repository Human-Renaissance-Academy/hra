/**
 * 교차 플랫폼 QA 전용 Playwright 설정입니다. 기본 E2E(tests/e2e)에는 포함되지 않습니다.
 *
 *   node tests/support/qa-cross-run.mjs -- npx --no-install playwright test -c tests/e2e-cross/playwright.config.ts
 */
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.mts",
  workers: 1,
  retries: 0,
  timeout: 120_000,
  reporter: "list",
  outputDir: `${process.env.TMPDIR ?? "/tmp"}/hra-qa-cross-results`,
  use: { trace: "off", screenshot: "off", video: "off" },
});
