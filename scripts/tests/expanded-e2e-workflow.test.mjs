/** 확장 검증이 운영 권한·자격 증명을 받거나 기존 필수 CI를 대체하지 않는지 확인한다. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "js-yaml";

const fixturePath = "/usr/bin:/bin";
const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const source = read(".github/workflows/expanded-e2e.yml");
const workflow = load(source);
const steps = workflow.jobs.expanded.steps;

test("확장 검증은 예약·수동 실행과 자체 변경 PR에 한정하며 토큰을 읽기 전용으로 둔다", () => {
  assert.ok(workflow.on.schedule[0].cron);
  assert.ok(Object.hasOwn(workflow.on, "workflow_dispatch"));
  assert.deepEqual(workflow.on.pull_request.branches, ["main"]);
  assert.ok(workflow.on.pull_request.paths.includes(".github/workflows/expanded-e2e.yml"));
  assert.ok(!Object.hasOwn(workflow.on, "pull_request_target"));
  assert.deepEqual(workflow.permissions, { contents: "read" });
  assert.doesNotMatch(source, /secrets\.|permissions:\s*write-all|id-token:/);
  assert.equal(workflow.concurrency["cancel-in-progress"], false);
  assert.ok(workflow.jobs.expanded["timeout-minutes"] <= 30);
});

test("운영 환경 파일·비밀값 없이 격리 DB와 Chromium을 준비한다", () => {
  const runs = steps.map((step) => step.run ?? "").join("\n");
  assert.match(runs, /HRA_TEST_PG_BIN/);
  assert.match(runs, /playwright install --with-deps chromium/);
  const browserInstall = steps.findIndex(
    (step) => step.run === "npx playwright install --with-deps chromium",
  );
  const networkContract = steps.findIndex(
    (step) => step.run === "node --test scripts/tests/expanded-*.test.mjs",
  );
  assert.ok(
    browserInstall >= 0 && networkContract > browserInstall,
    "실제 canary 검사 전에 브라우저가 설치되어야 한다",
  );
  assert.doesNotMatch(runs, /--env-file|db:push|vercel (?:env|deploy)/);
  const { env: fixtureEnvironment } = workflow.jobs.expanded;
  assert.equal(fixtureEnvironment.DATABASE_URL, "postgresql://ci:ci@127.0.0.1:1/isolated");
  for (const step of steps.filter((step) => step.uses?.startsWith("actions/checkout@"))) {
    assert.equal(step.with["persist-credentials"], false);
  }
});

test("수집만 성공한 것으로 끝내지 않고 공개 실행 뒤 G1을 필수 실행한다", () => {
  const command = JSON.parse(read("package.json")).scripts["test:e2e:expanded"];
  assert.match(command, /verify-site-routes\.mjs --browser public/);
  assert.match(command, /&& npm run test:academic-g1$/);
  assert.ok(steps.some((step) => step.run === "npm run test:e2e:expanded"));
  const requiredCi = read(".github/workflows/ci.yml");
  for (const command of [
    "npm run verify:auth-proxy",
    "npm run verify:editor-preview",
    "npm run test:academic-g1",
    "npm run test:e2e -- tests/e2e/ci-smoke.spec.ts --list",
    "npm run test:e2e -- tests/e2e/ci-smoke.spec.ts",
  ]) {
    assert.ok(requiredCi.includes(`run: ${command}`));
  }
});

test("실패 보고서도 사전 검사를 통과한 JSON 한 파일만 짧게 보관한다", () => {
  const upload = steps.find((step) => step.uses?.startsWith("actions/upload-artifact@"));
  assert.match(upload.uses, /@[a-f0-9]{40}$/);
  const safety = steps.find((step) => step.id === "artifact_safety");
  assert.equal(safety?.if, "always()");
  assert.match(
    safety?.run ?? "",
    /check-public-artifact\.mjs --kind expanded-public --file test-results\/expanded-public\.json/,
  );
  assert.equal(upload.if, "always() && steps.artifact_safety.outcome == 'success'");
  assert.equal(upload.with.path, "test-results/expanded-public.json");
  assert.equal(upload.with["retention-days"], 7);
  assert.doesNotMatch(upload.with.path, /\*|trace|video|storage/);
});

test("QA job은 빌드 후 실행하고 skip을 성공으로 끝내지 않으며 artifact를 올리지 않는다", () => {
  for (const name of ["qa-web", "qa-cross"]) {
    const job = workflow.jobs[name];
    assert.ok(job["timeout-minutes"] <= 30);
    assert.equal(job.if, undefined);
    assert.equal(job.permissions, undefined);
    assert.ok(
      job.steps.every((step) => step["continue-on-error"] === undefined && step.if === undefined),
    );
    assert.ok(job.steps.every((step) => !step.uses?.startsWith("actions/upload-artifact@")));
    const build = job.steps.findIndex((step) => step.run === "npm run build");
    const suite = job.steps.findIndex((step) => step.run?.includes("qa-strict-reporter.mjs"));
    assert.ok(build >= 0 && suite > build);
    for (const step of job.steps.filter((step) => step.uses?.startsWith("actions/checkout@"))) {
      assert.equal(step.with["persist-credentials"], false);
    }
  }
  const cross = workflow.jobs["qa-cross"].steps.map((step) => step.run ?? "").join("\n");
  assert.match(cross, /qa-resource-transport-parity\.test\.mjs/);
  assert.match(cross, /# skipped 0/);
  assert.match(cross, /numPendingTests/);
});

test("strict reporter는 skip·0건을 실패로 바꾼다", async () => {
  const { default: Reporter } = await import("../../tests/support/qa-strict-reporter.mjs");
  const run = (outcomes) => {
    const reporter = new Reporter();
    reporter.onBegin(
      {},
      { allTests: () => outcomes.map((outcome) => ({ outcome: () => outcome })) },
    );
    return reporter.onEnd({ status: "passed" }).status;
  };
  assert.equal(run(["expected"]), "passed");
  assert.equal(run(["expected", "skipped"]), "failed");
  assert.equal(run([]), "failed");
});

test("권한 일치 검사의 TAP 게이트는 describe.skip·0건·skip·todo를 실패 처리한다", () => {
  const step = workflow.jobs["qa-cross"].steps.find((item) => item.run?.includes("parity.tap"));
  // node 실행 뒤의 판정 부분만 합성 TAP에 그대로 실행합니다.
  const gate = step.run.slice(step.run.indexOf("qa-resource-transport-parity.test.mjs"));
  const script = gate.slice(gate.indexOf("\n") + 1);
  const directory = mkdtempSync(join(tmpdir(), "parity-gate-"));
  const status = (lines) => {
    writeFileSync(join(directory, "parity.tap"), `${lines.join("\n")}\n`);
    return spawnSync("bash", ["-e", "-c", script], {
      env: { PATH: fixturePath, RUNNER_TEMP: directory },
    }).status;
  };
  const summary = (tests, skipped = 0, todo = 0) => [
    `# tests ${tests}`,
    `# skipped ${skipped}`,
    `# todo ${todo}`,
  ];
  try {
    assert.equal(status(["ok 1 - 사례", ...summary(11)]), 0);
    assert.notEqual(status(["ok 1 - 묶음 # SKIP", ...summary(0)]), 0);
    assert.notEqual(status(summary(0)), 0);
    assert.notEqual(status(["ok 1 - 묶음 # SKIP", ...summary(3)]), 0);
    assert.notEqual(status(["ok 1 - 사례 # TODO", ...summary(3, 0, 1)]), 0);
    assert.notEqual(status(summary(3, 1)), 0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
