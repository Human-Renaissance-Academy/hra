/**
 * QA 격리 환경 실행기입니다.
 *
 *   node tests/support/qa/run.mjs [--dev] [--port N] [--flag 이름=true|false] --check
 *   node tests/support/qa/run.mjs [옵션] -- <명령> [인자...]   (명령의 종료 코드를 그대로 반환)
 *   node tests/support/qa/run.mjs [옵션]                        (Ctrl+C까지 서버 유지)
 */
import { spawn } from "node:child_process";
import { runCheck } from "./check.mjs";
import { QaError, repository, startQaEnvironment } from "./environment.mjs";
import { stopProcessGroup } from "./process-group.mjs";

function parseArguments(args) {
  const separator = args.indexOf("--");
  const own = separator < 0 ? args : args.slice(0, separator);
  const command = separator < 0 ? [] : args.slice(separator + 1);
  const options = { check: false, dev: false, flags: {} };
  for (let index = 0; index < own.length; index++) {
    const flag = /^([A-Z_]+)=(true|false)$/.exec(own[index + 1] ?? "");
    if (own[index] === "--check") options.check = true;
    else if (own[index] === "--dev") options.dev = true;
    else if (own[index] === "--port" && /^[0-9]{4,5}$/.test(own[index + 1] ?? "")) {
      options.port = Number(own[++index]);
    } else if (own[index] === "--flag" && flag) {
      options.flags[flag[1]] = flag[2];
      index++;
    } else {
      throw new QaError(
        "인자는 --check, --dev, --port <번호>, --flag 이름=true|false, -- <명령>입니다.",
      );
    }
  }
  return { options, command };
}

let environment, child, childStopped;
/** 명령의 그룹은 한 번만 정리합니다. 남은 프로세스가 있으면 실패로 끝냅니다. */
const stopCommand = () =>
  (childStopped ??= stopProcessGroup(child?.pid).catch(() => {
    console.error("QA_COMMAND_CLEANUP_FAILED");
    process.exitCode = 1;
  }));
let interrupted = false;
let release = () => undefined;
const interruption = new Promise((resolve) => {
  release = resolve;
});

try {
  const { options, command } = parseArguments(process.argv.slice(2));
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () => {
      interrupted = true;
      if (child?.pid) void stopCommand();
      release();
    });
  }
  environment = await startQaEnvironment(options);
  console.log(`QA_READY ${environment.origin}`);
  if (options.check && !(await runCheck(environment))) process.exitCode = 1;
  if (command.length && !interrupted) {
    child = spawn(command[0], command.slice(1), {
      cwd: repository,
      env: environment.childEnvironment,
      stdio: "inherit",
      detached: true,
    });
    const code = await new Promise((resolve) => {
      child.once("error", () => resolve(127));
      child.once("exit", (status) => resolve(status ?? 1));
    });
    await stopCommand();
    console.log(`QA_COMMAND_EXIT ${code}`);
    if (code !== 0) process.exitCode = code;
  } else if (!options.check && !interrupted) {
    const keepAlive = setInterval(() => undefined, 60_000);
    await interruption;
    clearInterval(keepAlive);
  }
  if (interrupted && command.length) process.exitCode = 130;
} catch (error) {
  console.error(
    error instanceof QaError ? error.message : `QA_ENVIRONMENT_FAILED ${error.message}`,
  );
  process.exitCode = 1;
} finally {
  if (environment) {
    // 실패한 실행은 비밀 값을 가린 서버 로그 끝부분을 남깁니다.
    if (process.exitCode) console.error(environment.log().split("\n").slice(-40).join("\n"));
    try {
      await environment.stop();
      console.log("PASS QA_CLEANUP");
    } catch (error) {
      console.error(error instanceof QaError ? error.message : "QA_CLEANUP_FAILED");
      process.exitCode = 1;
    }
  }
}
