/**
 * 교차 플랫폼 QA 실행기입니다. QA 격리 환경(qa/)의 서버·정리 절차를 그대로 쓰고
 * 자료실 업로드용 loopback 저장소와 수업일지 문서 설정만 더합니다.
 *
 *   node tests/support/qa-cross-run.mjs -- <명령> [인자...]
 *
 * production 빌드(npm run build)가 필요합니다. 모든 설정은 이 실행의 격리 서버에만 적용됩니다.
 */
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createCrossStore } from "./qa-cross-store.mjs";
import { runInQaEnvironment } from "./qa/command.mjs";
import { repository } from "./qa/environment.mjs";

const command = process.argv.slice(process.argv.indexOf("--") + 1);
if (!process.argv.includes("--") || !command.length) throw new Error("-- <명령>이 필요합니다.");

await runInQaEnvironment({
  command,
  start: {
    flags: { CLASS_LOG_DOCUMENTS_ENABLED: "true", CLASS_LOG_DOCUMENT_WRITES_ENABLED: "true" },
    resourceStore: {
      create: createCrossStore,
      preload: (store) => {
        const url = pathToFileURL(join(repository, "tests/support/qa-cross-preload.mjs"));
        url.searchParams.set("store", store.origin);
        return url;
      },
    },
  },
  environmentFor: (environment) => ({
    EXPO_PUBLIC_API_BASE_URL: environment.origin,
    HRA_CROSS_ACADEMIC_BROWSER_ORIGIN: environment.browserStoreOrigin,
    HRA_CROSS_RESOURCE_BROWSER_ORIGIN: environment.resourceBrowserOrigin,
  }),
});
