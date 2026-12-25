// @vitest-environment node
/**
 * QA 격리 환경의 거부 조건과 네트워크 경계를 PostgreSQL·Next 없이 확인합니다.
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { qaDatabaseUrl, qaNeonEndpoint } from "../support/neon-psql-transport.mjs";
import { assertIsolatedCheckout, startQaEnvironment } from "../support/qa/environment.mjs";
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
  ])("%s 요청을 차단한다", (_label, code, body) => {
    const { output, stderr } = probe(body);
    // 연결 실패(ENOTFOUND·ECONNREFUSED)와 구분되도록 차단 표식과 차단 오류를 함께 확인합니다.
    expect(stderr).toContain(`QA_G1_NETWORK_BLOCKED:${code}`);
    expect(output.error).toMatch(/QA_NETWORK_BLOCKED|차단|실행 범위/);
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
