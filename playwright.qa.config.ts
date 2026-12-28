/**
 * QA 웹 브라우저 매트릭스 설정입니다. 기본 `playwright.config.ts`·필수 CI와는 분리되며,
 * 격리 환경(tests/support/qa) 안에서 `node tests/support/qa-web-run.mjs`로만 실행합니다.
 *
 * - qa-pc-{chromium,firefox,webkit}: 데스크톱 핵심 여정 + 기존 공개 회귀 spec
 * - qa-mobile-{chromium,webkit}: 터치 기기 에뮬레이션(320~768px, 가로 방향). 실기기 검증이 아닙니다.
 * - HRA_QA_EDGE=1: Microsoft Edge가 설치된 곳에서만 qa-pc-edge를 추가합니다.
 */
import { defineConfig, devices } from "@playwright/test";

if (!process.env.PLAYWRIGHT_BASE_URL) {
  throw new Error("격리 환경에서 실행하세요: node tests/support/qa-web-run.mjs");
}

// next start는 127.0.0.1 요청의 인증 redirect를 localhost로 만듭니다. 쿠키·origin이 갈라지지 않게
// 브라우저는 처음부터 같은 서버를 localhost 주소로 엽니다.
const baseURL = process.env.PLAYWRIGHT_BASE_URL.replace("//127.0.0.1:", "//localhost:");

// 함께 실행하는 공개 spec의 공통 fixture(expanded-public-test)는 이 값이 있어야 외부 요청을 차단합니다.
process.env.HRA_PUBLIC_E2E_ORIGIN = baseURL;

// 합성 DB를 함께 쓰므로 기존 공개 spec은 데이터에 의존하지 않는 것만 다시 실행합니다.
const desktopSpecs = [
  "**/qa-web-{login,pc,submission,screens}.spec.mts",
  "**/{home,keyboard-navigation,notice-search-history,home-calendar-responsive}.spec.ts",
  "**/faq-accordion.spec.ts",
  // 시험용 브라우저 경계 자체가 엔진마다 실제로 막는지 확인합니다.
  "**/qa-browser-boundary.spec.ts",
];

// 이 사례는 Chromium 전용 접근성 트리 API(CDP)를 사용해 다른 엔진에서는 실행할 수 없습니다.
const chromiumOnly = /\[PUBLIC:FAQ_COLLAPSED\]/;
// WebKit 시험 도구는 업로드 본문을 로컬 저장소로 전달하지 못합니다(qa-web-submission.spec 설명).
const webkitExcluded = /\[PUBLIC:FAQ_COLLAPSED\]|\[UPLOAD\]/;

export default defineConfig({
  testDir: "./tests/e2e",
  forbidOnly: true,
  // 한 격리 DB를 공유하므로 직렬로 실행합니다. 재시도로 실패를 숨기지 않습니다.
  workers: 1,
  retries: 0,
  timeout: 60_000,
  outputDir: "test-results/qa-web",
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "qa-pc-chromium", testMatch: desktopSpecs, use: devices["Desktop Chrome"] },
    {
      name: "qa-pc-firefox",
      testMatch: desktopSpecs,
      grepInvert: chromiumOnly,
      use: devices["Desktop Firefox"],
    },
    {
      name: "qa-pc-webkit",
      testMatch: desktopSpecs,
      grepInvert: webkitExcluded,
      use: devices["Desktop Safari"],
    },
    ...(process.env.HRA_QA_EDGE === "1"
      ? [
          {
            name: "qa-pc-edge",
            testMatch: desktopSpecs,
            use: { ...devices["Desktop Edge"], channel: "msedge" },
          },
        ]
      : []),
    {
      name: "qa-mobile-chromium",
      testMatch: "**/qa-web-{login,mobile,submission,screens}.spec.mts",
      use: devices["Pixel 7"],
    },
    {
      name: "qa-mobile-webkit",
      testMatch: "**/qa-web-{login,mobile,submission,screens}.spec.mts",
      use: devices["iPhone 13"],
      grepInvert: webkitExcluded,
    },
  ],
});
