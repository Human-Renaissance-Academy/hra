/**
 * 시험 명령의 Node 프로세스(Playwright·Jest 등)에 NODE_OPTIONS --import로 로드해 loopback 밖 연결을 막습니다.
 * Playwright·Chromium 자체의 임의 포트를 써야 하므로 포트는 제한하지 않습니다. 브라우저는 시험 설정이 막습니다.
 */
import { installLoopbackSocketGuard } from "./loopback-guard.mjs";

installLoopbackSocketGuard({
  onBlocked: (code) => console.error(`QA_COMMAND_NETWORK_BLOCKED:${code}`),
});
