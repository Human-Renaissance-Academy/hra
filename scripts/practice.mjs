/**
 * 겨울합숙용 합성 데이터 실습 서버(#660)입니다.
 *
 * 역할:
 * - 새 임시 PostgreSQL을 만들어 실제 스키마와 합성 데이터를 넣고 `next dev`를 127.0.0.1에만 띄웁니다.
 * - DB 주소를 인자·환경변수로 받지 않습니다. 직접 만든 유닉스 소켓 DB 외에는 연결할 수 없습니다.
 * - 운영 자격 증명·OAuth·Blob 값은 자식 프로세스에 전달하지 않으며, 환경 파일이 있으면 실행을 거부합니다.
 * - 종료(Ctrl+C)하면 DB와 데이터를 삭제합니다.
 *
 * 사용법: HRA_TEST_PG_BIN=<PostgreSQL bin> node scripts/practice.mjs [--port 3100]
 *         HRA_TEST_PG_BIN=<PostgreSQL bin> node scripts/practice.mjs --check  (접근 경로 자동 확인 후 종료)
 * 안내: docs/getting-started/practice-environment.md
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  installPracticeFixture,
  practiceAccessCases,
  practiceAccounts,
  practiceBlobHost,
  practiceBlobToken,
  practicePassword,
} from "../tests/support/practice-fixture.mjs";
import { exportQaSchemaSql } from "../tests/support/qa-schema-export.mjs";
import { createQaPostgres } from "../tests/support/resource-qa-postgres.mjs";

const repository = dirname(dirname(fileURLToPath(import.meta.url)));

/** 학생이 바로 고칠 수 있는 안내만 담는 오류입니다. */
class PracticeError extends Error {}

/** `--check`와 `--port 번호`만 받습니다. 접속 대상을 바꾸는 인자는 없습니다. */
function parseArguments(args) {
  const options = { check: false, port: 3000 };
  for (let index = 0; index < args.length; index++) {
    if (args[index] === "--check") options.check = true;
    else if (args[index] === "--port" && /^[0-9]{4,5}$/.test(args[index + 1] ?? "")) {
      options.port = Number(args[++index]);
    } else {
      throw new PracticeError("사용할 수 있는 인자는 --check와 --port <번호>뿐입니다.");
    }
  }
  return options;
}

/** 실행 전에 운영 값이 섞이거나 지원하지 않는 환경을 거릅니다. */
function assertLocalPractice() {
  if (process.platform === "win32") {
    throw new PracticeError("Windows에서는 WSL2(Ubuntu) 터미널에서 실행해 주세요.");
  }
  if (process.env.VERCEL) {
    throw new PracticeError("배포 환경에서는 실습 서버를 실행할 수 없습니다.");
  }
  if (
    readdirSync(repository).some((name) =>
      /^\.env(?:\.(?:local|development|production|test))?(?:\.local)?$/.test(name),
    )
  ) {
    throw new PracticeError(
      ".env 파일이 있는 폴더에서는 실행하지 않습니다. 파일을 저장소 밖으로 옮기거나 새로 Clone한 폴더를 사용하세요.",
    );
  }
  const bin = process.env.HRA_TEST_PG_BIN;
  if (
    !bin ||
    !["initdb", "pg_ctl", "createdb", "psql"].every((name) => existsSync(join(bin, name)))
  ) {
    throw new PracticeError(
      "HRA_TEST_PG_BIN에 initdb·pg_ctl·createdb·psql이 있는 PostgreSQL bin 폴더를 지정하세요.",
    );
  }
  return bin;
}

/**
 * 이미 사용 중인 포트의 다른 서버에 요청을 보내지 않도록 먼저 확인합니다.
 * 안내 주소 `localhost`는 IPv6(`::1`)로 먼저 연결될 수 있어 두 루프백 주소를 모두 확인합니다.
 */
async function assertPortFree(port) {
  for (const host of ["127.0.0.1", "::1"]) {
    const listener = createServer();
    const free = await new Promise((resolve) => {
      // IPv6 루프백이 없는 환경에서는 그 주소로 연결될 수 없으므로 통과시킵니다.
      listener.once("error", (error) =>
        resolve(host === "::1" && ["EADDRNOTAVAIL", "EAFNOSUPPORT"].includes(error.code)),
      );
      listener.listen(port, host, () => listener.close(() => resolve(true)));
    });
    if (!free) {
      throw new PracticeError(`${port} 포트를 사용 중입니다. --port로 다른 번호를 지정하세요.`);
    }
  }
}

/** 외부 자격 증명·NODE_OPTIONS를 상속하지 않고 시스템 값과 합성 값만 전달합니다. */
function serverEnvironment(cluster, baseUrl) {
  return {
    ...Object.fromEntries(
      ["PATH", "HOME", "TMPDIR", "TMP", "TEMP"]
        .filter((key) => process.env[key])
        .map((key) => [key, process.env[key]]),
    ),
    ...cluster.environment,
    LC_ALL: "C",
    NODE_ENV: "development",
    NEXT_TELEMETRY_DISABLED: "1",
    AUTH_SECRET: randomBytes(48).toString("hex"),
    AUTH_TRUST_HOST: "true",
    AUTH_URL: baseUrl,
    NEXTAUTH_URL: baseUrl,
    NEXT_PUBLIC_APP_URL: baseUrl,
    AUTH_GOOGLE_ID: "",
    AUTH_GOOGLE_SECRET: "",
    AUTH_KAKAO_ID: "",
    AUTH_KAKAO_SECRET: "",
    BLOB_READ_WRITE_TOKEN: "",
    RESOURCE_PRIVATE_BLOB_ENABLED: "true",
    RESOURCE_PRIVATE_BLOB_HOST: practiceBlobHost,
    RESOURCE_PRIVATE_READ_WRITE_TOKEN: practiceBlobToken,
    NODE_OPTIONS: `--import=${JSON.stringify(join(repository, "tests/support/practice-preload.mjs"))}`,
  };
}

/** 첫 요청은 컴파일 때문에 느릴 수 있어 제한 시간 안에서 다시 확인합니다. */
async function waitUntilReady(baseUrl, stopped) {
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline && !stopped()) {
    try {
      const response = await fetch(`${baseUrl}/api/auth/csrf`, {
        signal: AbortSignal.timeout(60_000),
      });
      await response.body?.cancel();
      if (response.ok) return true;
    } catch {
      // 서버가 뜨기 전의 연결 실패는 잠시 뒤 다시 확인합니다.
      await delay(300);
      continue;
    }
    await delay(300);
  }
  return false;
}

/** 실제 CSRF·credentials 경로로 로그인해 세션 쿠키를 받습니다. 쿠키는 출력하지 않습니다. */
async function login(baseUrl, role) {
  const cookies = new Map();
  const collect = (response) => {
    for (const entry of response.headers.getSetCookie()) {
      const pair = entry.slice(0, entry.indexOf(";"));
      const separator = pair.indexOf("=");
      cookies.set(pair.slice(0, separator), pair.slice(separator + 1));
    }
  };
  const header = () => [...cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  const csrfResponse = await fetch(`${baseUrl}/api/auth/csrf`);
  collect(csrfResponse);
  const { csrfToken } = await csrfResponse.json();
  const response = await fetch(`${baseUrl}/api/auth/callback/credentials`, {
    method: "POST",
    redirect: "manual",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "X-Auth-Return-Redirect": "1",
      Origin: baseUrl,
      Cookie: header(),
    },
    body: new URLSearchParams({
      csrfToken,
      email: practiceAccounts[role].email,
      password: practicePassword,
      callbackUrl: `${baseUrl}/mypage`,
    }),
  });
  collect(response);
  await response.body?.cancel();
  if (![...cookies.keys()].some((name) => name.startsWith("authjs.session-token"))) {
    throw new PracticeError(`${role} 개발 로그인에 실패했습니다.`);
  }
  return header();
}

/** 공개 화면과 보호 자료의 허용·거부를 실제 HTTP로 확인합니다. */
async function runCheck(baseUrl) {
  let failed = 0;
  const report = (ok, label) => {
    if (!ok) failed++;
    console.log(`${ok ? "통과" : "실패"} ${label}`);
  };
  const request = (path, cookie) =>
    fetch(`${baseUrl}${path}`, {
      redirect: "manual",
      headers: cookie ? { Cookie: cookie } : {},
      signal: AbortSignal.timeout(120_000),
    });
  for (const [path, text] of [
    ["/about", "HRA"],
    ["/notices", "합성 공지"],
    ["/faculty", "합성 교수"],
    ["/press", "합성 언론보도"],
  ]) {
    const response = await request(path);
    const body = await response.text();
    report(response.status === 200 && body.includes(text), `공개 화면 ${path}`);
  }
  // 비로그인 이동이 다른 호스트로 가면 브라우저에서 로그인 쿠키가 빠지므로 origin까지 확인합니다.
  const guarded = await request("/resources");
  await guarded.body?.cancel();
  const target = new URL(guarded.headers.get("location") ?? "/", baseUrl);
  report(target.origin === baseUrl && target.pathname === "/login", "비로그인 /resources → /login");
  const sessions = { 비로그인: null };
  for (const role of Object.keys(practiceAccounts)) {
    sessions[role] = await login(baseUrl, role);
    report(true, `${role} 개발 로그인`);
  }
  for (const { label, path, expected } of practiceAccessCases) {
    for (const [role, result] of Object.entries(expected)) {
      const response = await request(path, sessions[role]);
      let ok;
      if (typeof result === "string") {
        const location = response.headers.get("location");
        ok = response.status === 307 && new URL(location, baseUrl).pathname === result;
      } else {
        ok = response.status === result;
      }
      if (ok && result === 200) {
        ok = response.headers.get("content-type") === "application/pdf";
      }
      await response.body?.cancel();
      report(ok, `${role} → ${label}: ${result}`);
    }
  }
  if (failed) throw new PracticeError(`접근 경로 확인 ${failed}건이 실패했습니다.`);
  console.log("접근 경로 확인을 모두 통과했습니다.");
}

/** 브라우저로 직접 확인할 계정과 주소를 안내합니다. */
function printGuide(baseUrl) {
  console.log(`\n실습 서버: ${baseUrl}  (종료: Ctrl+C, 종료하면 데이터가 삭제됩니다)`);
  console.log(`개발 로그인: ${baseUrl}/admin/login?callbackUrl=/mypage`);
  console.log(`비밀번호(공통): ${practicePassword}`);
  for (const [role, user] of Object.entries(practiceAccounts)) {
    console.log(`  ${role.padEnd(8)} ${user.email}`);
  }
  console.log("보호 자료 확인 주소:");
  for (const { label, path } of practiceAccessCases) {
    console.log(`  ${label}: ${baseUrl}${path}`);
  }
  console.log("");
}

let cluster, server, serverDone;
let stopping = false;

/** 직접 띄운 서버의 프로세스 그룹에만 종료 신호를 보냅니다. */
function signalServer(signal) {
  if (!server?.pid) return;
  try {
    process.kill(-server.pid, signal);
  } catch (error) {
    if (error.code !== "ESRCH") process.exitCode = 1;
  }
}

try {
  const options = parseArguments(process.argv.slice(2));
  const bin = assertLocalPractice();
  await assertPortFree(options.port);
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () => {
      stopping = true;
      signalServer("SIGTERM");
    });
  }

  console.log("임시 PostgreSQL과 합성 데이터를 준비합니다.");
  const schemaSql = exportQaSchemaSql(repository);
  cluster = createQaPostgres(bin);
  cluster.sql(schemaSql);
  cluster.sql(readFileSync(join(repository, "scripts/sql/rate-limit-reservations.sql"), "utf8"));
  installPracticeFixture(cluster);

  // Next는 요청 주소의 127.0.0.1을 localhost로 바꿔 이동시키므로, 로그인 쿠키가 유지되도록 localhost를 씁니다.
  // 수신은 아래 --hostname 127.0.0.1로 이 컴퓨터에만 제한합니다.
  const baseUrl = `http://localhost:${options.port}`;
  let exited = false;
  server = spawn(
    process.execPath,
    [
      join(repository, "node_modules/next/dist/bin/next"),
      "dev",
      "--webpack",
      "--hostname",
      "127.0.0.1",
      "--port",
      String(options.port),
    ],
    {
      cwd: repository,
      env: serverEnvironment(cluster, baseUrl),
      detached: true,
      stdio: ["ignore", options.check ? "ignore" : "inherit", options.check ? "ignore" : "inherit"],
    },
  );
  serverDone = new Promise((resolve) => {
    const done = () => {
      exited = true;
      resolve();
    };
    server.once("error", done);
    server.once("exit", done);
  });

  if (!(await waitUntilReady(baseUrl, () => exited || stopping))) {
    if (!stopping) throw new PracticeError("개발 서버를 시작하지 못했습니다.");
  } else if (options.check) {
    await runCheck(baseUrl);
  } else {
    printGuide(baseUrl);
    await serverDone;
    if (!stopping) throw new PracticeError("개발 서버가 예기치 않게 종료되었습니다.");
  }
} catch (error) {
  // 외부 라이브러리의 원문 오류는 SQL·경로를 담을 수 있어 직접 만든 안내만 그대로 출력합니다.
  console.error(error instanceof PracticeError ? error.message : "실습 환경 준비에 실패했습니다.");
  process.exitCode = 1;
} finally {
  if (server?.pid) {
    signalServer("SIGTERM");
    await Promise.race([serverDone, delay(5_000)]);
    signalServer("SIGKILL");
  }
  try {
    cluster?.close();
  } catch {
    console.error("임시 PostgreSQL 종료를 확인하지 못했습니다. 문서의 정리 방법을 따르세요.");
    process.exitCode = 1;
  }
}
