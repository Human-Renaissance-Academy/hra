/**
 * 격리 환경을 시작해 명령 하나를 실행하고, 어떤 경로로 끝나도 프로세스 그룹과 환경을 정리합니다.
 * SIGKILL로 실행기 자체를 죽이면 정리할 수 없습니다.
 */
import { spawn } from "node:child_process";
import { QaError, repository, startQaEnvironment } from "./environment.mjs";
import { stopProcessGroup } from "./process-group.mjs";

/**
 * command가 비어 있고 check도 없으면 중단 신호까지 서버를 유지합니다.
 * environmentFor(environment)는 명령에만 더할 환경값을 만듭니다.
 */
export async function runInQaEnvironment({
  start = {},
  command = [],
  check,
  environmentFor = () => ({}),
}) {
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
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () => {
      interrupted = true;
      if (child?.pid) void stopCommand();
      release();
    });
  }
  try {
    environment = await startQaEnvironment(start);
    console.log(`QA_READY ${environment.origin}`);
    console.log(`QA_LOGIN ${environment.loginUrl}`);
    if (check && !(await check(environment))) process.exitCode = 1;
    if (command.length && !interrupted) {
      child = spawn(command[0], command.slice(1), {
        cwd: repository,
        env: { ...environment.childEnvironment, ...environmentFor(environment) },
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
    } else if (!check && !interrupted) {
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
}
