/**
 * 직접 만든 프로세스 그룹을 끝까지 종료합니다. 명령이 정상 종료해도 남긴 백그라운드 자식까지 정리합니다.
 */
import { setTimeout as delay } from "node:timers/promises";

/** 그룹에 신호를 보냅니다. 그룹이 이미 없으면 false입니다. */
function signalGroup(pid, signal) {
  try {
    process.kill(-pid, signal);
    return true;
  } catch (error) {
    if (error.code === "ESRCH") return false;
    throw error;
  }
}

/** TERM 뒤 제한 시간 안에 비지 않으면 KILL하고, 그래도 남으면 예외를 던집니다. */
export async function stopProcessGroup(pid, { graceMs = 5_000 } = {}) {
  if (!pid) return;
  for (const signal of ["SIGTERM", "SIGKILL"]) {
    if (!signalGroup(pid, signal)) return;
    const deadline = Date.now() + graceMs;
    while (Date.now() < deadline) {
      await delay(50);
      if (!signalGroup(pid, 0)) return;
    }
  }
  throw new Error("QA_PROCESS_GROUP_REMAINS");
}
