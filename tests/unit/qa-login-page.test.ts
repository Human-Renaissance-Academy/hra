// @vitest-environment node
/**
 * QA 전용 로그인 화면이 격리 실행 밖에서 열리지 않는지 확인합니다.
 */
import { readdirSync, readFileSync } from "node:fs";
import { createServer, get, Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { qaDatabaseUrl } from "../support/neon-psql-transport.mjs";
import { assertQaLoginScope, installQaLoginPage, qaLoginPath } from "../support/qa/login-page.mjs";

const isolated = (port: number | string = 3999) => ({
  DATABASE_URL: qaDatabaseUrl,
  HRA_RESOURCE_QA_ROOT: "/tmp/qa-root",
  HRA_G1_APP_ORIGIN: `http://127.0.0.1:${port}`,
});

describe("설치 조건", () => {
  it.each([
    ["Production 배포", { VERCEL: "1", VERCEL_ENV: "production" }],
    ["Preview 배포", { VERCEL: "1", VERCEL_ENV: "preview" }],
    ["빈 VERCEL 값", { VERCEL: "" }],
    ["격리 DB가 아닌 연결", { DATABASE_URL: "postgresql://user@db.example.invalid/hra" }],
    ["격리 클러스터 표식 없음", { HRA_RESOURCE_QA_ROOT: "" }],
    ["loopback이 아닌 앱 주소", { HRA_G1_APP_ORIGIN: "http://10.0.0.5:3999" }],
    ["앱 주소 없음", { HRA_G1_APP_ORIGIN: "" }],
    ["NODE_ENV와 공개 플래그만", { DATABASE_URL: "", NEXT_PUBLIC_QA_LOGIN: "true" }],
  ])("%s이면 거부하고 서버를 바꾸지 않는다", (_label, override) => {
    const emit = Server.prototype.emit;
    expect(() => installQaLoginPage({ ...isolated(), ...override })).toThrow("QA_LOGIN_SCOPE");
    expect(Server.prototype.emit).toBe(emit);
  });

  it("격리 조건을 모두 만족하면 앱 포트를 돌려준다", () => {
    expect(assertQaLoginScope(isolated())).toBe(3999);
  });

  it("앱 코드와 설정은 QA 화면을 참조하지 않아 배포물에 경로가 없다", () => {
    const sources = readdirSync("src", { recursive: true, encoding: "utf8" })
      .filter((name) => /\.[cm]?[tj]sx?$/.test(name))
      .map((name) => join("src", name));
    for (const file of [...sources, "next.config.ts"]) {
      expect(readFileSync(file, "utf8"), file).not.toMatch(/__qa|tests\/support/);
    }
  });
});

describe("요청 조건", () => {
  const emit = Server.prototype.emit;
  let servers: Server[] = [];
  afterEach(async () => {
    Server.prototype.emit = emit;
    await Promise.all(servers.map((server) => new Promise((done) => server.close(done))));
    servers = [];
  });

  async function listen() {
    const server = createServer((_, response) => response.writeHead(404).end());
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    return (server.address() as AddressInfo).port;
  }

  const status = (port: number, host: string, path = qaLoginPath) =>
    new Promise((done, fail) => {
      get({ host: "127.0.0.1", port, path, headers: { Host: host } }, (response) => {
        response.resume();
        done(response.statusCode);
      }).on("error", fail);
    });

  it("앱 포트의 loopback Host 요청에만 응답한다", async () => {
    const app = await listen();
    const other = await listen();
    installQaLoginPage(isolated(app));
    expect(await status(app, `localhost:${app}`)).toBe(200);
    expect(await status(app, `127.0.0.1:${app}`, `${qaLoginPath}?callbackUrl=/member`)).toBe(200);
    expect(await status(app, `attacker.invalid:${app}`)).toBe(404);
    expect(await status(app, `localhost:${app}`, `${qaLoginPath}/x`)).toBe(404);
    expect(await status(other, `localhost:${other}`)).toBe(404);
  });
});
