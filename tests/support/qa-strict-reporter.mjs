/**
 * QA 확장 게이트 전용 Playwright reporter입니다.
 * skip·fixme·실행 0건과 필수 프로젝트·파일의 수집 누락은 Playwright 기본 종료 코드로는 성공이므로
 * 실패로 바꾸고, 사례 이름·상태만 담은 JUnit(test-results/junit/)을 남깁니다.
 * 사용: playwright test --reporter=list,./tests/support/qa-strict-reporter.mjs
 */
import { basename } from "node:path";
import { writeJunit } from "./qa-junit.mjs";

const desktopFiles = [
  "qa-web-login.spec.mts",
  "qa-web-pc.spec.mts",
  "qa-web-screens.spec.mts",
  "qa-web-submission.spec.mts",
  "qa-browser-boundary.spec.ts",
  "home.spec.ts",
  "keyboard-navigation.spec.ts",
  "notice-search-history.spec.ts",
  "home-calendar-responsive.spec.ts",
  "faq-accordion.spec.ts",
];
const mobileFiles = [
  "qa-web-login.spec.mts",
  "qa-web-mobile.spec.mts",
  "qa-web-screens.spec.mts",
  "qa-web-submission.spec.mts",
];

/**
 * 설정 파일별 필수 프로젝트와 spec입니다. 파일을 옮기거나 testMatch를 바꾸면 여기도 고쳐야 합니다.
 * 파일 단위 검사이므로 파일 안에서 사례를 지운 것은 감지하지 않습니다(리뷰 대상).
 */
export const requiredSuites = {
  "qa-web": {
    "qa-pc-chromium": desktopFiles,
    "qa-pc-firefox": desktopFiles,
    "qa-pc-webkit": desktopFiles,
    "qa-mobile-chromium": mobileFiles,
    "qa-mobile-webkit": mobileFiles,
  },
  // 교차 여정 설정은 프로젝트를 선언하지 않아 이름이 빈 문자열입니다.
  "qa-cross": { "": ["journeys.spec.mts"] },
  "qa-archive": { "": ["archive.spec.mts"] },
};

function suiteName(configFile = "") {
  const path = configFile.replaceAll("\\", "/");
  if (path.endsWith("/playwright.qa.config.ts")) return "qa-web";
  if (path.endsWith("/e2e-cross/playwright.config.ts")) return "qa-cross";
  if (path.endsWith("/e2e-archive/playwright.config.ts")) return "qa-archive";
  return undefined;
}

export default class QaStrictReporter {
  onBegin(config, suite) {
    this.suite = suite;
    this.name = suiteName(config?.configFile);
  }

  onEnd(result) {
    const tests = this.suite?.allTests() ?? [];
    // skipped에는 test.skip·fixme뿐 아니라 앞선 실패·시간 초과로 실행하지 못한 사례도 포함됩니다.
    const skipped = tests.filter((item) => item.outcome() === "skipped").length;
    console.log(`QA_STRICT total=${tests.length} skipped=${skipped}`);
    const missing = this.name ? this.missing(tests) : [];
    if (missing.length) console.log(`QA_STRICT missing=${missing.join(",")}`);
    if (this.name) this.report(tests);
    if (!tests.length || skipped || missing.length) return { status: "failed" };
    return { status: result.status };
  }

  missing(tests) {
    const collected = new Set(
      tests.map((item) => `${item.parent.project().name}:${basename(item.location.file)}`),
    );
    const required = { ...requiredSuites[this.name] };
    // Edge는 설치된 곳에서 HRA_QA_EDGE=1로 켠 실행에만 프로젝트가 생깁니다.
    if (this.name === "qa-web" && process.env.HRA_QA_EDGE === "1")
      required["qa-pc-edge"] = desktopFiles;
    return Object.entries(required).flatMap(([project, files]) =>
      files.map((file) => `${project}:${file}`).filter((key) => !collected.has(key)),
    );
  }

  report(tests) {
    writeJunit(
      `test-results/junit/${this.name}.xml`,
      tests.map((item) => {
        const outcome = item.outcome();
        return {
          // titlePath: ["", 프로젝트, 파일, ...묶음, 사례]
          suite: item.titlePath().slice(1, 3).join(" "),
          name: item.titlePath().slice(3).join(" › "),
          status:
            outcome === "skipped" ? "skipped" : outcome === "unexpected" ? "failed" : "passed",
          seconds: item.results.reduce((sum, run) => sum + run.duration, 0) / 1000,
        };
      }),
    );
  }
}
