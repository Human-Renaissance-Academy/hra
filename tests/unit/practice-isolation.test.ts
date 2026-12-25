// @vitest-environment node
/**
 * 실습 환경(#660)의 격리 경계 회귀 테스트입니다. PostgreSQL·Next 없이 실행합니다.
 *
 * - 실행기: 임시 폴더에 복사하고 PostgreSQL·drizzle-kit·next를 가짜로 바꿔, `.env` 거부·
 *   자식 환경 비상속·포트 확인을 실제 저장소를 건드리지 않고 확인합니다.
 * - preload: 별도 Node 프로세스에 로드해 외부 Neon·Blob 요청이 차단되는지 확인합니다.
 */
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { qaDatabaseUrl, qaNeonEndpoint } from "../support/neon-psql-transport.mjs";
import { practiceBlobHost, practiceBlobToken } from "../support/practice-fixture.mjs";

const repository = process.cwd();
let root: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "hra-practice-test-")));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** 임시 폴더 안에 파일을 만듭니다. */
function write(path: string, content: string) {
  const target = join(root, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
  return target;
}

/** 실행기가 읽는 파일만 복사하고 외부 프로그램은 가짜로 둡니다. */
function createSandbox() {
  for (const path of ["scripts/practice.mjs", "scripts/sql", "tests/support"]) {
    cpSync(join(repository, path), join(root, path), { recursive: true });
  }
  mkdirSync(join(root, "node_modules"));
  symlinkSync(join(repository, "node_modules/bcryptjs"), join(root, "node_modules/bcryptjs"));
  write("node_modules/drizzle-kit/bin.cjs", `console.log('CREATE TABLE "users" ();');`);
  // 가짜 next는 받은 환경만 기록하고 종료하므로 실행기는 "시작하지 못함"으로 끝납니다.
  write(
    "node_modules/next/dist/bin/next",
    `require("node:fs").writeFileSync("child-env.json", JSON.stringify(process.env));`,
  );
  for (const program of ["initdb", "pg_ctl", "createdb", "psql"]) {
    chmodSync(write(`pg/${program}`, "#!/bin/sh\n/bin/cat >/dev/null\n"), 0o755);
  }
}

/** 복사한 실행기를 지정한 환경만으로 실행합니다. */
function runSandbox(port: number, environment: Record<string, string> = {}) {
  return spawnSync(process.execPath, [join(root, "scripts/practice.mjs"), "--port", String(port)], {
    cwd: root,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "",
      NODE_ENV: "test",
      TMPDIR: root,
      HRA_TEST_PG_BIN: join(root, "pg"),
      ...environment,
    },
    timeout: 60_000,
  });
}

/** 지정한 루프백 주소의 빈 포트를 잡습니다. */
function listen(host: string) {
  return new Promise<{ server: Server; port: number }>((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(0, host, () => {
      const address = server.address();
      if (address && typeof address === "object") done({ server, port: address.port });
    });
  });
}

const close = (server: Server) => new Promise((done) => server.close(done));

/** 확인 시점에 비어 있는 포트 번호를 얻습니다. */
async function freePort() {
  const { server, port } = await listen("127.0.0.1");
  await close(server);
  return port;
}

/** IPv6 루프백이 없는 환경에서는 [::1] 점유 사례를 만들 수 없습니다. */
const hasIpv6 = await listen("::1").then(
  async ({ server }) => {
    await close(server);
    return true;
  },
  () => false,
);

// 실행기는 Windows 직접 실행을 거부하므로 그 환경에서는 확인하지 않습니다.
describe.skipIf(process.platform === "win32")("실습 실행기의 격리", () => {
  beforeEach(createSandbox);

  it.each([".env", ".env.local", ".env.production.local"])(
    "%s 파일이 있으면 DB와 서버를 만들기 전에 거부한다",
    async (name) => {
      write(name, "DATABASE_URL=postgresql://user@db.example.invalid/hra\n");
      const result = runSandbox(await freePort());
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(".env 파일이 있는 폴더");
      expect(result.stdout).toBe("");
      expect(existsSync(join(root, "child-env.json"))).toBe(false);
    },
  );

  it("부모의 비밀 값과 NODE_OPTIONS를 서버 환경에 넘기지 않는다", async () => {
    const secrets = {
      DATABASE_URL: "postgresql://leak@db.example.invalid/hra",
      AUTH_SECRET: "leak-auth-secret",
      BLOB_READ_WRITE_TOKEN: "leak-blob-token",
      RESOURCE_PRIVATE_READ_WRITE_TOKEN: "leak-private-token",
      AUTH_GOOGLE_SECRET: "leak-google-secret",
      PGHOSTADDR: "leak-host-address",
      NODE_OPTIONS: "--title=leak-node-options",
      UNRELATED_SECRET: "leak-unrelated",
    };
    runSandbox(await freePort(), secrets);
    const text = readFileSync(join(root, "child-env.json"), "utf8");
    const child = JSON.parse(text);
    expect(text).not.toContain("leak");
    expect(child.DATABASE_URL).toBe(qaDatabaseUrl);
    expect(child.BLOB_READ_WRITE_TOKEN).toBe("");
    expect(child.RESOURCE_PRIVATE_READ_WRITE_TOKEN).toBe(practiceBlobToken);
    expect(child.NODE_OPTIONS).toContain("practice-preload.mjs");
    // 실행기는 종료할 때 최대 5초의 대기 타이머를 남겨 기본 제한 시간보다 길게 둡니다.
  }, 30_000);

  it.each(["127.0.0.1", ...(hasIpv6 ? ["::1"] : [])])(
    "%s에서 사용 중인 포트는 거부한다",
    async (host) => {
      const { server, port } = await listen(host);
      try {
        const result = runSandbox(port);
        expect(result.status).toBe(1);
        expect(result.stderr).toContain("포트를 사용 중");
        expect(result.stdout).toBe("");
      } finally {
        await close(server);
      }
    },
  );
});

describe("실습 preload의 외부 요청 차단", () => {
  /** preload를 로드한 프로세스에서 요청 하나를 보내고 상태 또는 차단 안내를 받습니다. */
  function request(url: string, init: { method?: string; headers?: Record<string, string> } = {}) {
    write("qa-scope.json", JSON.stringify({ root, port: "55487" }));
    const preload = pathToFileURL(resolve("tests/support/practice-preload.mjs")).href;
    const script = `
      try {
        const response = await fetch(${JSON.stringify(url)}, ${JSON.stringify(init)});
        console.log(JSON.stringify({ status: response.status }));
      } catch (error) {
        console.log(JSON.stringify({ error: error.message }));
      }`;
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
        },
        timeout: 30_000,
      },
    );
    return JSON.parse(result.stdout) as { status?: number; error?: string };
  }

  it.each([
    [
      "외부 Neon",
      "https://api.ep-other.example.invalid/sql",
      { method: "POST", headers: { "Neon-Connection-String": "postgresql://user@other/hra" } },
      "외부 DB",
    ],
    [
      "다른 접속 문자열",
      qaNeonEndpoint,
      { method: "POST", headers: { "Neon-Connection-String": "postgresql://user@other/hra" } },
      "실행 범위",
    ],
    ["공개 Blob", "https://other.public.blob.vercel-storage.com/a.pdf", {}, "외부 파일 저장소"],
    [
      "Blob API",
      "https://vercel.com/api/blob?pathname=a.pdf",
      { method: "PUT" },
      "외부 파일 저장소",
    ],
  ])("%s 요청을 차단한다", (_label, url, init, message) => {
    expect(request(url, init).error).toContain(message);
  });

  it("합성 저장소는 올바른 토큰의 읽기만 응답한다", () => {
    const url = `https://${practiceBlobHost}/practice/sample.pdf`;
    const headers = { authorization: `Bearer ${practiceBlobToken}` };
    expect(request(url, { headers }).status).toBe(200);
    expect(request(url).status).toBe(403);
    expect(request(url, { method: "PUT", headers }).status).toBe(403);
  });
});
