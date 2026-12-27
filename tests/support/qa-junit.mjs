/**
 * QA 확장 게이트의 JUnit 보고서를 만듭니다. 공개 저장소 artifact로 올리므로
 * 사례 이름·상태·시간만 담고 실패 메시지·스택·stdout·첨부는 담지 않습니다(토큰·쿠키 혼입 방지).
 *
 *   node --test --test-reporter=./tests/support/qa-junit.mjs ...   (기본 export: node:test reporter)
 *   node tests/support/qa-junit.mjs <jest --json 결과> <xml 출력>
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const escape = (value) =>
  String(value)
    .replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD]/g, "")
    .replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/** cases: [{ suite, name, status: "passed" | "failed" | "skipped", seconds }] */
export function junitXml(cases) {
  const count = (status) => cases.filter((item) => item.status === status).length;
  const body = cases.map(({ suite, name, status, seconds = 0 }) => {
    const open = `<testcase classname="${escape(suite)}" name="${escape(name)}" time="${seconds.toFixed(3)}"`;
    if (status === "passed") return `${open}/>`;
    return `${open}><${status === "skipped" ? "skipped" : "failure"}/></testcase>`;
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuite name="hra-qa" tests="${cases.length}" failures="${count("failed")}" skipped="${count("skipped")}">`,
    ...body,
    "</testsuite>",
    "",
  ].join("\n");
}

export function writeJunit(file, cases) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, junitXml(cases));
}

/** node:test reporter. 묶음(suite) 자체는 사례로 세지 않습니다. */
export default async function* nodeJunit(events) {
  const cases = [];
  for await (const { type, data } of events) {
    if (type !== "test:pass" && type !== "test:fail") continue;
    if (data.details?.type === "suite") continue;
    cases.push({
      suite: "node",
      name: data.name,
      status:
        data.skip !== undefined || data.todo !== undefined
          ? "skipped"
          : type === "test:pass"
            ? "passed"
            : "failed",
      seconds: (data.details?.duration_ms ?? 0) / 1000,
    });
  }
  yield junitXml(cases);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [input, output] = process.argv.slice(2);
  const report = JSON.parse(readFileSync(input, "utf8"));
  writeJunit(
    output,
    report.testResults.flatMap((file) =>
      file.assertionResults.map((item) => ({
        suite: "jest",
        name: item.fullName,
        status:
          item.status === "passed" ? "passed" : item.status === "failed" ? "failed" : "skipped",
        seconds: (item.duration ?? 0) / 1000,
      })),
    ),
  );
}
