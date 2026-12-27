/**
 * QA 로그인 화면(`/__qa/login`)이 격리 QA 실행기 밖에서는 열리지 않는지 실제 프로세스로 확인합니다.
 *
 * - QA preload 없이 일반 `next start`로 띄운 production 빌드는 404입니다.
 * - 격리 조건이 없는 실행에서는 preload와 실행기가 시작을 거부합니다.
 * - DB 주소는 연결할 수 없는 합성 값이며 운영 자원·환경 파일을 읽지 않습니다.
 *
 * 실행: 환경을 제거한 `npm run build` 뒤
 *   node --test tests/integration/qa-login-closed.test.mjs
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { get } from "node:http";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  childProcess,
  freePort,
  safeEnvironment,
  stopChild,
  waitForApp,
} from "../support/mobile-bearer-runtime.mjs";

const repository = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const unreachableDatabase = "postgresql://ci:ci@127.0.0.1:1/isolated";

/** Host를 직접 지정해 상태 코드만 읽습니다. */
const status = (port, path, host) =>
  new Promise((resolve, reject) => {
    get({ host: "127.0.0.1", port, path, headers: { Host: host } }, (response) => {
      response.resume();
      resolve(response.statusCode);
    }).on("error", reject);
  });

describe("일반 next start", () => {
  let app, port;

  before(async () => {
    assert.ok(existsSync(join(repository, ".next/BUILD_ID")), "production 빌드가 필요합니다.");
    port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    app = childProcess(
      process.execPath,
      [
        join(repository, "node_modules/next/dist/bin/next"),
        "start",
        "-H",
        "127.0.0.1",
        "-p",
        String(port),
      ],
      {
        cwd: repository,
        env: {
          ...safeEnvironment(),
          NODE_ENV: "production",
          NEXT_TELEMETRY_DISABLED: "1",
          DATABASE_URL: unreachableDatabase,
          AUTH_SECRET: randomBytes(48).toString("hex"),
          AUTH_TRUST_HOST: "true",
          AUTH_URL: origin,
          NEXT_PUBLIC_APP_URL: origin,
        },
      },
    );
    await waitForApp(origin, app);
  });

  after(() => stopChild(app));

  it("앱은 응답하지만 QA 로그인 경로는 404다", async () => {
    for (const host of [`localhost:${port}`, `127.0.0.1:${port}`]) {
      assert.equal(await status(port, "/api/auth/csrf", host), 200);
      assert.equal(await status(port, "/__qa/login", host), 404);
      assert.equal(await status(port, "/__qa/login?callbackUrl=%2Fmypage", host), 404);
    }
  });
});

describe("격리 조건이 없는 실행", () => {
  const run = (args, env) =>
    spawnSync(process.execPath, args, {
      cwd: repository,
      env: { ...safeEnvironment(), ...env },
      encoding: "utf8",
      timeout: 60_000,
    });

  it("QA preload는 시작을 실패시킨다", () => {
    const result = run(["--import", "./tests/support/qa/preload.mjs", "-e", "console.log('UP')"], {
      DATABASE_URL: unreachableDatabase,
      HRA_G1_APP_ORIGIN: "http://127.0.0.1:3000",
    });
    assert.equal(result.status, 1);
    assert.ok(!result.stdout.includes("UP"));
  });

  it("QA 실행기는 배포 환경에서 서버를 띄우지 않는다", () => {
    const result = run(["tests/support/qa/run.mjs", "--check"], { VERCEL: "1" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /배포 환경에서는 실행할 수 없습니다/);
    assert.ok(!result.stdout.includes("QA_READY"));
  });
});
