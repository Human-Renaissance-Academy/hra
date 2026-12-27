/**
 * Playwright 설정 파일
 *
 * 역할:
 * - E2E 테스트를 `tests/e2e` 하위에서 실행합니다.
 * - 로컬에서 별도 base URL을 주지 않으면 Next 개발 서버를 자동으로 띄우도록 설정합니다.
 * - 우선 Chromium 1개 프로젝트부터 시작해 기본 스모크 테스트를 빠르게 돌릴 수 있게 합니다.
 */

import { defineConfig, devices } from "@playwright/test";

const port = 3100;
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "./tests/e2e",
  // QA 브라우저 매트릭스는 격리 환경과 playwright.qa.config.ts에서만 실행합니다.
  testIgnore: "**/qa-web-*.spec.mts",
  use: {
    baseURL,
    trace: "on-first-retry",
  },
  webServer: process.env.PLAYWRIGHT_BASE_URL
    ? undefined
    : {
        command: `npm run dev -- --hostname 127.0.0.1 --port ${port}`,
        // 격리 CI에는 운영 DB를 연결하지 않으므로 정적 로그인 화면으로 서버 준비 상태를 확인합니다.
        url: `${baseURL}/login`,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
      },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
      },
    },
  ],
});
