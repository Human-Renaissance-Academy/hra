/**
 * 모바일 Bearer 검증과 같은 격리 구성(임시 PostgreSQL, 합성 계정, loopback private 저장소, production Next)을
 * 에뮬레이터 검증용으로 띄웁니다. 환경 파일·운영 자격 증명을 읽거나 전달하지 않습니다.
 */
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer, request as forward } from "node:http";
import { join } from "node:path";
import { createAcademicPrivateStore } from "../support/academic-private-store.mjs";
import { installMobileFixture } from "../support/mobile-bearer-fixture.mjs";
import {
  appEnvironment,
  childProcess,
  stopChild,
  waitForApp,
} from "../support/mobile-bearer-runtime.mjs";
import { createQaPostgres } from "../support/resource-qa-postgres.mjs";
import { appPort, uploadPort } from "./targets.mjs";

const blobHost = "academicg1qa.private.blob.vercel-storage.com";

/** 앱의 직접 업로드를 격리 저장소로 중계합니다. 업로드 경로 외 요청은 거부합니다. */
async function startUploadRelay(storeOrigin) {
  const server = createServer((incoming, outgoing) => {
    if (!incoming.url?.startsWith("/api/blob/?")) {
      outgoing.writeHead(403).end();
      return;
    }
    const upstream = forward(
      new URL(incoming.url, storeOrigin),
      {
        method: incoming.method,
        headers: { ...incoming.headers, "x-hra-test-blob-origin": "https://vercel.com" },
      },
      (response) => {
        outgoing.writeHead(response.statusCode ?? 502, response.headers);
        response.pipe(outgoing);
      },
    );
    upstream.on("error", () => outgoing.destroy());
    incoming.pipe(upstream);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(uploadPort, "127.0.0.1", resolve);
  });
  return server;
}

export async function startBackend(root) {
  if (
    [
      ".env",
      ".env.local",
      ".env.production",
      ".env.production.local",
      ".env.development",
      ".env.development.local",
    ].some((name) => existsSync(join(root, name)))
  )
    throw new Error("환경 파일이 있는 체크아웃에서는 실행하지 않습니다.");
  const blobToken = `vercel_blob_rw_academicg1qa_${randomBytes(24).toString("hex")}`;
  let cluster, store, relay, app;
  const close = async () => {
    await stopChild(app);
    relay?.closeAllConnections();
    relay?.close();
    await store?.close();
    cluster?.close();
  };
  try {
    cluster = createQaPostgres(process.env.HRA_TEST_PG_BIN);
    installMobileFixture(cluster);
    // 앱은 일정을 한국 시각 달력으로 읽으므로, runner 시간대와 무관하게 오늘 남은 일정이 되도록 맞춥니다.
    cluster.sql(
      `UPDATE schedule_events SET event_date=(clock_timestamp() AT TIME ZONE 'Asia/Seoul')::date + time '23:59'`,
    );
    store = await createAcademicPrivateStore({ host: blobHost, token: blobToken });
    relay = await startUploadRelay(store.origin);
    const origin = `http://127.0.0.1:${appPort}`;
    app = childProcess(
      process.execPath,
      [
        join(root, "node_modules/next/dist/bin/next"),
        "start",
        "--hostname",
        "127.0.0.1",
        "--port",
        String(appPort),
      ],
      {
        cwd: root,
        env: appEnvironment({
          root,
          cluster,
          origin,
          store,
          blobToken,
          authSecret: randomBytes(48).toString("hex"),
          cronSecret: randomBytes(32).toString("hex"),
        }),
      },
    );
    await waitForApp(origin, app);
    return { cluster, store, app, close };
  } catch (error) {
    await close();
    throw error;
  }
}
