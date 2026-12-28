/**
 * QA 격리 환경 실행기입니다.
 *
 *   node tests/support/qa/run.mjs [--dev] [--manual] [--port N] [--flag 이름=true|false] --check
 *   node tests/support/qa/run.mjs [옵션] -- <명령> [인자...]   (명령의 종료 코드를 그대로 반환)
 *   node tests/support/qa/run.mjs [옵션]                        (Ctrl+C까지 서버 유지)
 *
 * --manual은 수동 QA용 제출 표본을 더합니다(docs/developer/manual-qa.md).
 */
import { runCheck } from "./check.mjs";
import { runInQaEnvironment } from "./command.mjs";
import { QaError } from "./environment.mjs";

function parseArguments(args) {
  const separator = args.indexOf("--");
  const own = separator < 0 ? args : args.slice(0, separator);
  const command = separator < 0 ? [] : args.slice(separator + 1);
  const options = { check: false, dev: false, flags: {} };
  for (let index = 0; index < own.length; index++) {
    const flag = /^([A-Z_]+)=(true|false)$/.exec(own[index + 1] ?? "");
    if (own[index] === "--check") options.check = true;
    else if (own[index] === "--dev") options.dev = true;
    else if (own[index] === "--manual") options.manual = true;
    else if (own[index] === "--port" && /^[0-9]{4,5}$/.test(own[index + 1] ?? "")) {
      options.port = Number(own[++index]);
    } else if (own[index] === "--flag" && flag) {
      options.flags[flag[1]] = flag[2];
      index++;
    } else {
      throw new QaError(
        "인자는 --check, --dev, --manual, --port <번호>, --flag 이름=true|false, -- <명령>입니다.",
      );
    }
  }
  return { options, command };
}

try {
  const { options, command } = parseArguments(process.argv.slice(2));
  const { check, ...start } = options;
  await runInQaEnvironment({ start, command, check: check ? runCheck : undefined });
} catch (error) {
  console.error(
    error instanceof QaError ? error.message : `QA_ENVIRONMENT_FAILED ${error.message}`,
  );
  process.exitCode = 1;
}
