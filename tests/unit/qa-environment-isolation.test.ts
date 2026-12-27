// @vitest-environment node
/**
 * QA 격리 환경의 거부 조건과 네트워크 경계를 PostgreSQL·Next 없이 확인합니다.
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { childProcess, safeEnvironment } from "../support/mobile-bearer-runtime.mjs";
import { qaDatabaseUrl, qaNeonEndpoint } from "../support/neon-psql-transport.mjs";
import {
  assertIsolatedCheckout,
  startQaEnvironment,
  stopServer,
} from "../support/qa/environment.mjs";
import { stopProcessGroup } from "../support/qa/process-group.mjs";

let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "hra-qa-env-test-")));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

const allowed = () => ({ dev: true, directory: root, vercel: "", pgBin: "/pg/bin" });

describe("시작 거부 조건", () => {
  it.each([".env", ".env.local", ".env.production.local"])("%s 파일을 거부한다", (name) => {
    writeFileSync(join(root, name), "DATABASE_URL=postgresql://user@db.example.invalid/hra\n");
    expect(() => assertIsolatedCheckout(allowed())).toThrow(".env 파일");
  });

  it("배포 환경, PostgreSQL 미지정, 빌드 없는 production 시작을 거부한다", () => {
    expect(() => assertIsolatedCheckout({ ...allowed(), vercel: "1" })).toThrow("배포 환경");
    expect(() => assertIsolatedCheckout({ ...allowed(), pgBin: "" })).toThrow("HRA_TEST_PG_BIN");
    expect(() => assertIsolatedCheckout({ ...allowed(), dev: false })).toThrow("production 빌드");
    expect(() => assertIsolatedCheckout(allowed())).not.toThrow();
  });

  it("모바일 폴더의 환경 파일도 거부한다", () => {
    mkdirSync(join(root, "apps/mobile"), { recursive: true });
    writeFileSync(join(root, "apps/mobile/.env.local"), "EXPO_PUBLIC_API_BASE_URL=x\n");
    expect(() => assertIsolatedCheckout(allowed())).toThrow(".env 파일");
  });

  it("부모의 운영 환경변수·자격 증명은 자식에게 넘기지 않는다", () => {
    for (const name of [
      "DATABASE_URL",
      "AUTH_SECRET",
      "BLOB_READ_WRITE_TOKEN",
      "RESOURCE_PRIVATE_READ_WRITE_TOKEN",
      "VERCEL_TOKEN",
      "NODE_OPTIONS",
      "HTTPS_PROXY",
    ]) {
      vi.stubEnv(name, "operational-value");
    }
    const passed = Object.keys(safeEnvironment());
    const allowedNames = ["PATH", "HOME", "TMPDIR", "TMP", "TEMP", "SYSTEMROOT"];
    expect(passed.filter((name) => !allowedNames.includes(name))).toEqual([]);
  });

  it("보류 중인 기능 설정은 켤 수 없다", async () => {
    // 거부가 사라져도 실제 환경을 띄우지 않고 다른 오류로 실패하도록 PostgreSQL을 비웁니다.
    vi.stubEnv("HRA_TEST_PG_BIN", "");
    await expect(
      startQaEnvironment({ dev: true, flags: { ACADEMIC_STAFF_ENABLED: "true" } }),
    ).rejects.toThrow("바꿀 수 없는 설정");
  });

  it.each([["--database-url"], ["https://db.example.invalid"]])(
    "실행기는 대상을 바꾸는 인자를 거부한다: %s",
    (argument) => {
      const result = spawnSync(process.execPath, ["tests/support/qa/run.mjs", argument], {
        encoding: "utf8",
        env: { PATH: process.env.PATH ?? "", NODE_ENV: "test" },
        timeout: 30_000,
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("인자는 --check");
      expect(result.stdout).toBe("");
    },
  );
});

describe("서버 preload의 네트워크 경계", () => {
  /** preload를 로드한 별도 프로세스에서 주어진 코드를 실행합니다. */
  function probe(body: string) {
    writeFileSync(join(root, "qa-scope.json"), JSON.stringify({ root, port: "55487" }));
    const preload = pathToFileURL(resolve("tests/support/qa/preload.mjs")).href;
    const script = `
      try { console.log(JSON.stringify(await (async () => { ${body} })())); }
      catch (error) { console.log(JSON.stringify({ error: String(error.cause?.message ?? error.message) })); }
      process.exit(0);`;
    const result = spawnSync(
      process.execPath,
      ["--import", preload, "--input-type=module", "--eval", script],
      {
        encoding: "utf8",
        env: {
          PATH: process.env.PATH ?? "",
          NODE_ENV: "test",
          HRA_RESOURCE_QA_ROOT: root,
          HRA_TEST_PG_BIN: join(root, "pg"),
          DATABASE_URL: qaDatabaseUrl,
          PGHOST: root,
          PGPORT: "55487",
          PGUSER: "hra_resource_qa",
          PGDATABASE: "hra_resource_qa",
          PGSSLMODE: "disable",
          HRA_G1_APP_ORIGIN: "http://127.0.0.1:3999",
          HRA_G1_STORE_ORIGIN: "http://127.0.0.1:3998",
          ACADEMIC_SUBMISSION_BLOB_HOST: "academicg1qa.private.blob.vercel-storage.com",
          RESOURCE_PRIVATE_BLOB_HOST: "qaresource.private.blob.vercel-storage.com",
          RESOURCE_PRIVATE_READ_WRITE_TOKEN: "vercel_blob_rw_qaresource_local",
        },
        timeout: 30_000,
      },
    );
    return { output: JSON.parse(result.stdout), stderr: result.stderr };
  }

  /** 주어진 loopback 포트에서 외부 주소로 307 응답하는 서버를 띄우는 코드입니다. */
  const redirecting = `
    const { createServer } = await import("node:http");
    const server = createServer((_, response) => {
      response.writeHead(307, { location: "https://example.invalid/" }).end();
    });
    await new Promise((done) => server.listen(3998, "127.0.0.1", done));`;

  it.each([
    ["외부 HTTPS", "UNKNOWN_HOST", `await fetch("https://example.invalid/");`],
    ["다른 loopback 포트", "LOOPBACK_OTHER_PORT", `await fetch("http://127.0.0.1:3997/");`],
    [
      "외부 소켓",
      "SOCKET",
      `const net = await import("node:net"); net.connect({ host: "192.0.2.1", port: 80 });`,
    ],
    [
      "외부 DB",
      "DATABASE",
      `await fetch("https://api.ep-other.example.invalid/sql", { method: "POST", headers: { "Neon-Connection-String": "postgresql://user@other/hra" } });`,
    ],
    [
      "다른 접속 문자열",
      "DATABASE",
      `await fetch(${JSON.stringify(qaNeonEndpoint)}, { method: "POST", headers: { "Neon-Connection-String": "postgresql://user@other/hra" } });`,
    ],
    [
      "TLS",
      "SOCKET",
      `const tls = await import("node:tls"); tls.connect({ host: "192.0.2.1", port: 443 });`,
    ],
    [
      "node:http",
      "SOCKET",
      `const http = await import("node:http"); http.get("http://192.0.2.1/");`,
    ],
    [
      "외부 WebSocket",
      "(?:UNKNOWN_HOST|SOCKET)",
      `await new Promise((done, fail) => { const ws = new WebSocket("wss://example.invalid/"); ws.onopen = done; ws.onerror = () => fail(new Error("QA_NETWORK_BLOCKED")); });`,
    ],
    [
      "다른 loopback 포트 원시 소켓",
      "SOCKET_LOCAL_PORT",
      `const net = await import("node:net"); net.connect({ host: "127.0.0.1", port: 3997 });`,
    ],
    [
      "유닉스 소켓",
      "SOCKET_UNIX",
      `const net = await import("node:net"); net.connect({ path: "/tmp/hra-qa-absent.sock" });`,
    ],
    [
      "허용 서버의 외부 리디렉션",
      "UNKNOWN_HOST",
      `${redirecting} await fetch("http://127.0.0.1:3998/");`,
    ],
  ])("%s 요청을 차단한다", (_label, code, body) => {
    const { output, stderr } = probe(body);
    // 연결 실패(ENOTFOUND·ECONNREFUSED)와 구분되도록 차단 표식과 차단 오류를 함께 확인합니다.
    expect(stderr).toMatch(new RegExp(`QA_G1_NETWORK_BLOCKED:${code}`));
    expect(output.error).toMatch(/QA_NETWORK_BLOCKED|차단|실행 범위/);
  });

  it.each([
    ["외부 HTTPS", `await fetch("https://example.invalid/");`],
    [
      "외부 리디렉션",
      `const { createServer } = await import("node:http");
       const server = createServer((_, response) => response.writeHead(302, { location: "http://192.0.2.1/" }).end());
       await new Promise((done) => server.listen(0, "127.0.0.1", done));
       await fetch("http://127.0.0.1:" + server.address().port + "/");`,
    ],
    [
      "외부 WebSocket",
      `await new Promise((done, fail) => { const ws = new WebSocket("ws://192.0.2.1/"); ws.onopen = done; ws.onerror = () => fail(new Error("QA_NETWORK_BLOCKED")); });`,
    ],
  ])("시험 명령의 Node 프로세스도 %s 연결을 차단한다", (_label, body) => {
    const script = `
      try { ${body} console.log("REACHED"); } catch { console.log("REFUSED"); }
      process.exit(0);`;
    const guard = pathToFileURL(resolve("tests/support/qa/local-only.mjs")).href;
    const result = spawnSync(
      process.execPath,
      ["--import", guard, "--input-type=module", "--eval", script],
      {
        encoding: "utf8",
        env: { PATH: process.env.PATH ?? "", NODE_ENV: "test" },
        timeout: 30_000,
      },
    );
    expect(result.stdout.trim()).toBe("REFUSED");
    expect(result.stderr).toContain("QA_COMMAND_NETWORK_BLOCKED:SOCKET");
  });

  it("자료 저장소는 올바른 토큰의 읽기만 합성 파일로 응답한다", () => {
    const { output } = probe(`
      const url = "https://qaresource.private.blob.vercel-storage.com/qa/sample.pdf";
      const headers = { authorization: "Bearer vercel_blob_rw_qaresource_local" };
      return [
        (await fetch(url, { headers })).status,
        (await fetch(url)).status,
        (await fetch(url, { method: "PUT", headers })).status,
      ];`);
    expect(output).toEqual([200, 403, 403]);
  });
});

describe.skipIf(process.platform === "win32")("서버 종료 뒤 로그 검사", () => {
  it("종료 처리 중에 남긴 차단 표식까지 읽는다", async () => {
    const app = childProcess(
      process.execPath,
      [
        "--eval",
        `process.on("SIGTERM", () => { process.stderr.write("QA_G1_NETWORK_BLOCKED:SOCKET\\n", () => process.exit(0)); });
         setInterval(() => {}, 1000); console.log("READY");`,
      ],
      { env: { PATH: process.env.PATH ?? "", NODE_ENV: "test" } },
    );
    await vi.waitFor(() => expect(app.output()).toContain("READY"));
    const { failures, output } = await stopServer(app, { graceMs: 500 });
    expect(failures).toEqual([]);
    expect(output).toContain("QA_G1_NETWORK_BLOCKED:SOCKET");
  });
});

describe.skipIf(process.platform === "win32")("명령 프로세스 그룹 정리", () => {
  /** 셸이 남긴 백그라운드 자식까지 그룹이 비는지 확인합니다. */
  it.each([
    ["정상 종료 뒤 남은 자식", "sleep 30 >/dev/null 2>&1 &"],
    ["TERM을 무시하는 자식", "trap '' TERM; sleep 30 >/dev/null 2>&1 &"],
  ])("%s을 종료한다", async (_label, script) => {
    const child = spawn("sh", ["-c", script], { detached: true, stdio: "ignore" });
    await new Promise((done) => child.once("exit", done));
    expect(() => process.kill(-child.pid!, 0)).not.toThrow();
    await stopProcessGroup(child.pid, { graceMs: 500 });
    expect(() => process.kill(-child.pid!, 0)).toThrow("ESRCH");
  });
});
