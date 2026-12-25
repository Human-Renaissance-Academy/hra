/**
 * QA 확장 게이트 전용 Playwright reporter입니다.
 * skip·fixme·실행 0건은 Playwright 기본 종료 코드로는 성공이므로 실패로 바꿉니다.
 * 사용: playwright test --reporter=list,./tests/support/qa-strict-reporter.mjs
 */
export default class QaStrictReporter {
  onBegin(_config, suite) {
    this.suite = suite;
  }

  onEnd(result) {
    const tests = this.suite?.allTests() ?? [];
    // skipped에는 test.skip·fixme뿐 아니라 앞선 실패·시간 초과로 실행하지 못한 사례도 포함됩니다.
    const skipped = tests.filter((item) => item.outcome() === "skipped").length;
    console.log(`QA_STRICT total=${tests.length} skipped=${skipped}`);
    if (!tests.length || skipped) return { status: "failed" };
    return { status: result.status };
  }
}
