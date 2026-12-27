/**
 * Playwright 컨텍스트의 통신을 지정한 loopback host:port로만 보내는 시험용 프록시입니다.
 * 페이지 요청·리디렉션·WebSocket·context.request가 모두 이 프록시를 지나며, 목록 밖은 연결을 끊고 기록합니다.
 * 서비스워커는 등록하지 않습니다. 이 옵션을 쓴 컨텍스트에만 적용되고 WebRTC 같은 UDP는 다루지 않습니다.
 */
import { createServer, request as httpRequest } from "node:http";
import { connect } from "node:net";

export async function startBrowserBoundary(origins) {
  const allowed = new Set(
    origins.map((origin) => {
      const url = new URL(origin);
      if (!["127.0.0.1", "localhost"].includes(url.hostname) || !url.port) {
        throw new Error("QA_BROWSER_SCOPE");
      }
      return url.host;
    }),
  );
  const denied = [];
  const sockets = new Set();
  const permit = (host, socket) => {
    if (allowed.has(host)) return true;
    denied.push(host);
    socket.destroy();
    return false;
  };
  /** localhost도 서버가 바인딩한 IPv4 loopback으로만 연결합니다. */
  const upstream = (host) => ({ host: "127.0.0.1", port: Number(host.split(":")[1]) });
  const proxy = createServer((incoming, response) => {
    const url = new URL(incoming.url, "http://invalid.invalid");
    if (!permit(url.host, incoming.socket)) return;
    const forward = httpRequest(
      {
        ...upstream(url.host),
        method: incoming.method,
        path: `${url.pathname}${url.search}`,
        headers: incoming.headers,
      },
      (answer) => {
        response.writeHead(answer.statusCode, answer.rawHeaders);
        answer.pipe(response);
      },
    );
    forward.on("error", () => response.destroy());
    incoming.pipe(forward);
  });
  // HTTPS 저장소와 WebSocket은 CONNECT 터널로 옵니다.
  proxy.on("connect", (incoming, client, head) => {
    client.on("error", () => client.destroy());
    if (!permit(incoming.url, client)) return;
    const server = connect(upstream(incoming.url), () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      server.write(head);
      server.pipe(client);
      client.pipe(server);
    });
    sockets.add(server);
    server.on("error", () => client.destroy());
    client.on("close", () => server.destroy());
    server.on("close", () => sockets.delete(server));
  });
  proxy.on("upgrade", (incoming, client) => {
    denied.push(`UPGRADE ${incoming.url}`);
    client.destroy();
  });
  proxy.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  return {
    contextOptions: {
      proxy: { server: `http://127.0.0.1:${proxy.address().port}` },
      serviceWorkers: /** @type {"block"} */ ("block"),
    },
    denied,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => proxy.close(resolve));
    },
  };
}
