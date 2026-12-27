/**
 * QA 브라우저 경계(tests/support/qa/browser-boundary.mjs)가 허용 origin 밖을 실제로 막는지 확인합니다.
 * 앱 서버를 쓰지 않고 loopback의 임시 서버 둘(허용·금지)만 사용합니다.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";
import { startBrowserBoundary } from "../support/qa/browser-boundary.mjs";

const servers: Server[] = [];
const reached: string[] = [];
let allowed = "";
let forbidden = "";

async function listen(server: Server) {
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

test.beforeAll(async () => {
  const other = createServer((request, response) => {
    reached.push(`HTTP ${request.url}`);
    response.writeHead(200, { "access-control-allow-origin": "*" }).end("forbidden");
  });
  other.on("upgrade", (request, socket) => {
    reached.push(`UPGRADE ${request.url}`);
    socket.destroy();
  });
  forbidden = await listen(other);
  allowed = await listen(
    createServer((request, response) => {
      if (request.url === "/redirect") {
        response.writeHead(302, { location: `${forbidden}/redirected` }).end();
      } else {
        if (request.url === "/sw.js") reached.push("SERVICE_WORKER");
        response
          .writeHead(200, {
            "content-type": request.url === "/sw.js" ? "text/javascript" : "text/html",
          })
          .end(request.url === "/sw.js" ? "" : "<!doctype html><title>qa</title>");
      }
    }),
  );
});

test.afterAll(async () => {
  for (const server of servers) {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
});

test("허용 origin 밖의 요청·리디렉션·WebSocket·서비스워커를 막는다", async ({ browser }) => {
  const boundary = await startBrowserBoundary([allowed]);
  const context = await browser.newContext(boundary.contextOptions);
  try {
    const page = await context.newPage();
    expect((await page.goto(allowed))?.status()).toBe(200);
    expect((await context.request.get(allowed)).status()).toBe(200);

    // 페이지 스크립트의 직접 요청, 허용 서버를 거친 리디렉션, WebSocket
    for (const target of [`${forbidden}/direct`, "/redirect", "http://192.0.2.1/external"]) {
      expect(
        await page.evaluate(
          (url) =>
            fetch(url).then(
              () => "reached",
              () => "refused",
            ),
          target,
        ),
        target,
      ).toBe("refused");
    }
    for (const target of [forbidden.replace("http", "ws"), "ws://192.0.2.1/"]) {
      expect(
        await page.evaluate(
          (url) =>
            new Promise((done) => {
              const socket = new WebSocket(url);
              socket.onopen = () => done("reached");
              socket.onerror = () => done("refused");
            }),
          target,
        ),
        target,
      ).toBe("refused");
    }
    await page.evaluate(() => navigator.serviceWorker?.register("/sw.js").catch(() => undefined));

    // route를 거치지 않는 API 요청도 리디렉션을 따라 밖으로 나가지 않아야 합니다.
    const followed = await context.request.get(`${allowed}/redirect`, { timeout: 10_000 }).then(
      (response) => response.status(),
      () => "refused",
    );
    expect(followed).not.toBe(200);
    await expect(page.goto(`${allowed}/redirect`)).rejects.toThrow(
      /net::ERR_|NS_ERROR_|Connection terminated unexpectedly/, // Chromium·Firefox·WebKit
    );

    expect(reached).toEqual([]);
    // 연결 실패가 아니라 경계가 거부했다는 것을 확인합니다. 브라우저 자체 요청은 판정하지 않습니다.
    expect(boundary.denied).toEqual(expect.arrayContaining([new URL(forbidden).host, "192.0.2.1"]));
    // 외부 WebSocket은 Chromium·Firefox는 CONNECT, WebKit은 upgrade 요청으로 프록시에 옵니다.
    expect(
      boundary.denied.some((entry) => ["192.0.2.1:80", "UPGRADE ws://192.0.2.1/"].includes(entry)),
    ).toBe(true);
  } finally {
    await context.close();
    await boundary.close();
  }
});
