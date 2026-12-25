/**
 * 교차 플랫폼 QA 실행기입니다. QA 격리 환경(qa/)의 구성 요소를 그대로 쓰고
 * 자료실 업로드용 loopback 저장소와 수업일지 문서 설정만 더합니다.
 *
 *   node tests/support/qa-cross-run.mjs -- <명령> [인자...]
 *
 * production 빌드(npm run build)가 필요합니다. 모든 설정은 이 실행의 격리 서버에만 적용됩니다.
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createAcademicPrivateStore } from "./academic-private-store.mjs";
import {
  childProcess,
  freePort,
  safeEnvironment,
  stopChild,
  waitForApp,
} from "./mobile-bearer-runtime.mjs";
import { assertIsolatedCheckout, defaultFlags, repository } from "./qa/environment.mjs";
import { installQaEnvironmentFixture } from "./qa/fixture.mjs";
import { academicBlobHost, personas, resourceBlobHost } from "./qa/personas.mjs";
import { createCrossStore } from "./qa-cross-store.mjs";
import { createQaPostgres } from "./resource-qa-postgres.mjs";

const command = process.argv.slice(process.argv.indexOf("--") + 1);
if (!process.argv.includes("--") || !command.length) throw new Error("-- <명령>이 필요합니다.");
assertIsolatedCheckout();

const token = (host) => `vercel_blob_rw_${host.split(".")[0]}_${randomBytes(24).toString("hex")}`;
const academicToken = token(academicBlobHost);
const resourceToken = token(resourceBlobHost);
const port = await freePort();
const origin = `http://127.0.0.1:${port}`;
let cluster, academicStore, resourceStore, app, child;

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    if (child?.pid) process.kill(-child.pid, "SIGTERM");
  });
}

try {
  cluster = createQaPostgres(process.env.HRA_TEST_PG_BIN);
  installQaEnvironmentFixture(cluster, repository);
  academicStore = await createAcademicPrivateStore({
    host: academicBlobHost,
    token: academicToken,
    browserTls: true,
  });
  resourceStore = await createCrossStore({ host: resourceBlobHost, token: resourceToken });
  const shared = {
    ...safeEnvironment(),
    ...cluster.environment,
    HRA_G1_APP_ORIGIN: origin,
    HRA_G1_STORE_ORIGIN: academicStore.origin,
    ACADEMIC_SUBMISSION_BLOB_HOST: academicBlobHost,
    ACADEMIC_SUBMISSION_READ_WRITE_TOKEN: academicToken,
  };
  const crossPreload = pathToFileURL(join(repository, "tests/support/qa-cross-preload.mjs"));
  crossPreload.searchParams.set("store", resourceStore.origin);
  const preload = (path) => `--import=${JSON.stringify(join(repository, path))}`;
  app = childProcess(
    process.execPath,
    [
      join(repository, "node_modules/next/dist/bin/next"),
      "start",
      "--hostname",
      "127.0.0.1",
      "--port",
      String(port),
    ],
    {
      cwd: repository,
      env: {
        ...shared,
        ...defaultFlags,
        CLASS_LOG_DOCUMENTS_ENABLED: "true",
        CLASS_LOG_DOCUMENT_WRITES_ENABLED: "true",
        LC_ALL: "C",
        NODE_ENV: "production",
        NEXT_TELEMETRY_DISABLED: "1",
        AUTH_SECRET: randomBytes(48).toString("hex"),
        CRON_SECRET: randomBytes(32).toString("hex"),
        AUTH_TRUST_HOST: "true",
        AUTH_URL: origin,
        NEXTAUTH_URL: origin,
        NEXT_PUBLIC_APP_URL: origin,
        AUTH_GOOGLE_ID: "",
        AUTH_GOOGLE_SECRET: "",
        AUTH_KAKAO_ID: "",
        AUTH_KAKAO_SECRET: "",
        BLOB_READ_WRITE_TOKEN: "",
        RESOURCE_PRIVATE_BLOB_HOST: resourceBlobHost,
        RESOURCE_PRIVATE_READ_WRITE_TOKEN: resourceToken,
        ACADEMIC_APPROVER_USER_ID: personas.manager.id,
        ACADEMIC_UPLOAD_CLEANUP_ENABLED: "false",
        ACADEMIC_UPLOAD_CLEANUP_DELETE_ENABLED: "false",
        VERCEL_BLOB_CALLBACK_URL: origin,
        VERCEL_BLOB_RETRIES: "0",
        NODE_OPTIONS: `${preload("tests/support/qa/preload.mjs")} --import=${JSON.stringify(crossPreload.href)}`,
      },
    },
  );
  await waitForApp(origin, app);
  console.log(`QA_READY ${origin}`);
  child = spawn(command[0], command.slice(1), {
    cwd: repository,
    stdio: "inherit",
    detached: true,
    env: {
      ...shared,
      CI: "true",
      HRA_E2E_BASE_URL: origin,
      EXPO_PUBLIC_API_BASE_URL: origin,
      HRA_CROSS_ACADEMIC_BROWSER_ORIGIN: academicStore.browserOrigin,
      HRA_CROSS_RESOURCE_BROWSER_ORIGIN: resourceStore.browserOrigin,
    },
  });
  const code = await new Promise((resolve) => {
    child.once("error", () => resolve(127));
    child.once("exit", (status) => resolve(status ?? 1));
  });
  console.log(`QA_COMMAND_EXIT ${code}`);
  process.exitCode = code;
} finally {
  const output = app?.output() ?? "";
  // 앞 단계가 실패해도 나머지 저장소와 임시 PostgreSQL은 반드시 정리합니다.
  for (const close of [
    () => stopChild(app),
    () => academicStore?.close(),
    () => resourceStore?.close(),
    () => cluster?.close(),
  ]) {
    try {
      await close();
    } catch {
      console.error("QA_CROSS_CLOSE_FAILED");
      process.exitCode = 1;
    }
  }
  const blocked = [...new Set(output.match(/QA_G1_NETWORK_BLOCKED:[A-Z_0-9]+/g) ?? [])];
  const leaked = output.includes(academicToken) || output.includes(resourceToken);
  if (blocked.length || leaked || (cluster && existsSync(cluster.root))) {
    console.error(`QA_CROSS_CLEANUP_FAILED ${blocked.join(" ")}${leaked ? " SECRET_IN_LOG" : ""}`);
    process.exitCode = 1;
  } else console.log("PASS QA_CLEANUP");
  if (process.exitCode && !leaked) {
    console.error(
      output
        .replace(/(hra_(?:at|rt)_|vercel_blob_(?:client|rw)_)[A-Za-z0-9_+/=-]+/g, "$1[비밀]")
        .split("\n")
        .slice(-60)
        .join("\n"),
    );
  }
}
