/**
 * 실행마다 새 PostgreSQL·private 저장소·Next 서버를 띄우는 QA 격리 환경입니다.
 * 대상 주소·DB를 입력받지 않고, 환경 파일·배포 환경에서는 거부하며, 종료 때 정리를 확인합니다.
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createAcademicPrivateStore } from "../academic-private-store.mjs";
import {
  childProcess,
  freePort,
  safeEnvironment,
  stopChild,
  waitForApp,
} from "../mobile-bearer-runtime.mjs";
import { createQaPostgres } from "../resource-qa-postgres.mjs";
import { installQaEnvironmentFixture } from "./fixture.mjs";
import { qaLoginPath } from "./login-page.mjs";
import { installManualSamples } from "./manual-samples.mjs";
import { academicBlobHost, personas, resourceBlobHost } from "./personas.mjs";
import { stopProcessGroup } from "./process-group.mjs";

export const repository = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));

/** 직접 만든 안내만 담는 오류입니다. */
export class QaError extends Error {}

/**
 * 격리 서버에서만 바꿀 수 있는 기능 설정입니다. 보류 중인 G2/G3 기능은 목록에 두지 않습니다.
 * 기본값은 G1 게이트와 같습니다.
 */
export const defaultFlags = {
  ACADEMIC_ENABLED: "true",
  ACADEMIC_ENROLLMENT_WRITES_ENABLED: "true",
  ACADEMIC_UPLOADS_ENABLED: "true",
  ACADEMIC_SUBMISSION_ARTIFACTS_ENABLED: "false",
  CLASS_LOG_DOCUMENTS_ENABLED: "false",
  CLASS_LOG_DOCUMENT_WRITES_ENABLED: "false",
  WEEKLY_GUIDE_ENABLED: "false",
  RESOURCE_PRIVATE_BLOB_ENABLED: "true",
};

/** 환경 파일·배포 환경·Windows 직접 실행을 거부합니다. */
export function assertIsolatedCheckout({
  dev = false,
  directory = repository,
  vercel = process.env.VERCEL,
  pgBin = process.env.HRA_TEST_PG_BIN,
} = {}) {
  if (process.platform === "win32") throw new QaError("WSL2·Linux·macOS에서 실행하세요.");
  if (vercel) throw new QaError("배포 환경에서는 실행할 수 없습니다.");
  // Expo가 읽는 모바일 폴더의 환경 파일도 같은 기준으로 거부합니다.
  const mobile = join(directory, "apps/mobile");
  if (
    [directory, ...(existsSync(mobile) ? [mobile] : [])].some((folder) =>
      readdirSync(folder).some((name) =>
        /^\.env(?:\.(?:local|development|production|test))?(?:\.local)?$/.test(name),
      ),
    )
  ) {
    throw new QaError(".env 파일이 있는 폴더에서는 실행하지 않습니다.");
  }
  if (!pgBin) throw new QaError("HRA_TEST_PG_BIN이 필요합니다.");
  if (!dev && !existsSync(join(directory, ".next/BUILD_ID"))) {
    throw new QaError("production 빌드가 없습니다. npm run build 후 실행하거나 --dev를 쓰세요.");
  }
}

/** 지정 포트가 비어 있는지 확인해 다른 서버에 요청을 보내지 않습니다. */
export async function portIsFree(port) {
  const listener = createServer();
  return new Promise((resolve) => {
    listener.once("error", () => resolve(false));
    listener.listen(port, "127.0.0.1", () => listener.close(() => resolve(true)));
  });
}

/**
 * 서버와 그 프로세스 그룹을 끝낸 뒤의 전체 로그를 돌려줍니다. 종료 중에 남긴 차단 표식·비밀 값도
 * 검사해야 하므로 먼저 읽지 않습니다. 정리하지 못한 단계 이름은 failures에 담습니다.
 */
export async function stopServer(app, { graceMs } = {}) {
  const failures = [];
  for (const [name, step] of [
    ["서버", () => stopChild(app)],
    ["서버 프로세스 그룹", () => stopProcessGroup(app?.child.pid, { graceMs })],
  ]) {
    try {
      await step();
    } catch {
      failures.push(name);
    }
  }
  // 출력 파이프가 비워질 때까지 기다리되, 그룹 밖 자식이 파이프를 잡고 있으면 5초에서 끊습니다.
  await Promise.race([app?.done, delay(5_000, undefined, { ref: false })]);
  return { failures, output: app?.output() ?? "" };
}

/**
 * resourceStore를 주면 자료실 저장소 요청을 받을 loopback 저장소를 함께 띄웁니다.
 * create({host, token})는 {origin, browserOrigin, close}를, preload(store)는 서버에 더 로드할 URL을 돌려줍니다.
 *
 * 환경을 시작합니다. 반환한 stop()은 여러 번 호출해도 안전하며,
 * 정리 실패·비밀 값 로그 노출·외부 연결 시도가 있으면 예외를 던집니다.
 */
export async function startQaEnvironment({
  dev = false,
  port,
  flags = {},
  manual = false,
  resourceStore,
  preloads = [],
} = {}) {
  // 설정 거부는 체크아웃·PostgreSQL 조건보다 먼저 확인합니다.
  for (const [name, value] of Object.entries(flags)) {
    if (!Object.hasOwn(defaultFlags, name) || !["true", "false"].includes(value)) {
      throw new QaError(`바꿀 수 없는 설정입니다: ${name}`);
    }
  }
  assertIsolatedCheckout({ dev });
  const appPort = port ?? (await freePort());
  if (!(await portIsFree(appPort))) throw new QaError(`${appPort} 포트를 사용 중입니다.`);
  const origin = `http://127.0.0.1:${appPort}`;
  const token = (host) => `vercel_blob_rw_${host.split(".")[0]}_${randomBytes(24).toString("hex")}`;
  const academicToken = token(academicBlobHost);
  const resourceToken = token(resourceBlobHost);
  const authSecret = randomBytes(48).toString("hex");
  const cronSecret = randomBytes(32).toString("hex");
  let cluster, store, resources, app, stopped;

  const redact = (text) =>
    [academicToken, resourceToken, authSecret, cronSecret]
      .reduce((value, secret) => value.replaceAll(secret, "[비밀]"), text)
      .replace(/(hra_(?:at|rt)_|vercel_blob_client_)[A-Za-z0-9_+/=-]+/g, "$1[비밀]")
      .replace(/(authjs\.(?:session-token|csrf-token)[^=\s]*=)[^;\s]+/g, "$1[비밀]");

  async function release() {
    // 한 단계가 실패해도 나머지 자원, 특히 임시 PostgreSQL은 반드시 닫습니다.
    const { failures, output } = await stopServer(app);
    for (const [name, step] of [
      ["파일 저장소", () => store?.close()],
      ["자료 저장소", () => resources?.close()],
      ["PostgreSQL", () => cluster?.close()],
    ]) {
      try {
        await step();
      } catch {
        failures.push(name);
      }
    }
    if (failures.length) throw new QaError(`정리에 실패했습니다: ${failures.join(", ")}`);
    if (cluster && existsSync(cluster.root))
      throw new QaError("임시 PostgreSQL 정리에 실패했습니다.");
    if (app && !(await portIsFree(appPort))) throw new QaError("서버 포트가 해제되지 않았습니다.");
    if (redact(output) !== output) throw new QaError("서버 로그에 비밀 값이 남았습니다.");
    const attempts = [...new Set(output.match(/QA_G1_NETWORK_BLOCKED:[A-Z_0-9]+/g) ?? [])];
    if (attempts.length) {
      throw new QaError(`서버가 외부 연결을 시도해 차단했습니다: ${attempts.join(" ")}`);
    }
  }
  const stop = () => (stopped ??= release());

  try {
    cluster = createQaPostgres(process.env.HRA_TEST_PG_BIN);
    installQaEnvironmentFixture(cluster, repository);
    store = await createAcademicPrivateStore({
      host: academicBlobHost,
      token: academicToken,
      browserTls: true,
    });
    if (manual) await installManualSamples(cluster, store, academicToken);
    resources = await resourceStore?.create({ host: resourceBlobHost, token: resourceToken });
    const imports = [join(repository, "tests/support/qa/preload.mjs")];
    if (resources) imports.push(resourceStore.preload(resources).href);
    // 시험이 더하는 서버 preload(tests/ 안의 고정 파일)입니다. 명령줄 입력을 받지 않습니다.
    imports.push(...preloads);
    // 서버와 시험 프로세스가 함께 쓰는 값입니다. 모두 이번 실행에서만 유효한 합성 값입니다.
    const shared = {
      ...safeEnvironment(),
      ...cluster.environment,
      HRA_G1_APP_ORIGIN: origin,
      HRA_G1_STORE_ORIGIN: store.origin,
      ACADEMIC_SUBMISSION_BLOB_HOST: academicBlobHost,
      ACADEMIC_SUBMISSION_READ_WRITE_TOKEN: academicToken,
    };
    const serverEnvironment = {
      ...shared,
      ...defaultFlags,
      ...flags,
      // 서버는 사용자 홈의 도구 자격 증명·설정을 볼 필요가 없습니다.
      HOME: cluster.root,
      LC_ALL: "C",
      NODE_ENV: dev ? "development" : "production",
      NEXT_TELEMETRY_DISABLED: "1",
      AUTH_SECRET: authSecret,
      CRON_SECRET: cronSecret,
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
      NODE_OPTIONS: imports.map((path) => `--import=${JSON.stringify(path)}`).join(" "),
    };
    app = childProcess(
      process.execPath,
      [
        join(repository, "node_modules/next/dist/bin/next"),
        ...(dev ? ["dev", "--webpack"] : ["start"]),
        "--hostname",
        "127.0.0.1",
        "--port",
        String(appPort),
      ],
      { cwd: repository, env: serverEnvironment },
    );
    try {
      await waitForApp(origin, app);
    } catch {
      console.error(redact(app.output()).split("\n").slice(-30).join("\n"));
      throw new QaError("Next 서버를 시작하지 못했습니다.");
    }
    const context = {
      origin,
      // 브라우저는 localhost로 열어야 인증 redirect와 Cookie의 host가 갈라지지 않습니다.
      loginUrl: `http://localhost:${appPort}${qaLoginPath}`,
      storeOrigin: store.origin,
      browserStoreOrigin: store.browserOrigin,
      blobHost: academicBlobHost,
      resourceBrowserOrigin: resources?.browserOrigin,
      flags: { ...defaultFlags, ...flags },
      manual,
    };
    // 시험 도구가 만드는 임시 파일은 실행 폴더에 두어 환경과 함께 지웁니다.
    const temporary = join(cluster.root, "tmp");
    mkdirSync(temporary);
    const localOnly = pathToFileURL(join(repository, "tests/support/qa/local-only.mjs"));
    writeFileSync(join(cluster.root, "qa-context.json"), JSON.stringify(context), { mode: 0o600 });
    return {
      ...context,
      cluster,
      store,
      stop,
      log: () => redact(app.output()),
      childEnvironment: {
        ...shared,
        CI: "true",
        TMPDIR: temporary,
        NODE_OPTIONS: `--import=${JSON.stringify(localOnly.href)}`,
        PLAYWRIGHT_BASE_URL: origin,
        HRA_E2E_BASE_URL: origin,
      },
    };
  } catch (error) {
    // 정리 실패는 알리되 처음의 시작 오류를 덮지 않습니다.
    try {
      await stop();
    } catch (cleanupError) {
      console.error(cleanupError instanceof QaError ? cleanupError.message : "QA_CLEANUP_FAILED");
    }
    throw error;
  }
}
