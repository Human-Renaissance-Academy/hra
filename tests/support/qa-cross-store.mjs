/**
 * 교차 플랫폼 QA 전용 loopback 비공개 자료 저장소입니다.
 * 자료실(강의자료·수업일지 문서)의 직접 업로드를 실제 SDK 형식으로 받습니다. 학사 제출 저장소와는 별개이며,
 * 합성 토큰의 서명·경로·만료·크기·MIME을 검사합니다. 운영 코드에서는 import하지 않습니다.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { createSecureServer } from "node:http2";
import { academicGateTls } from "./academic-g1-tls.mjs";

const maximumBytes = 52_428_800;
const reply = (response, status, body) => {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify(body));
};
const deny = (response, status = 403, code = "forbidden") =>
  reply(response, status, { error: { code, message: "격리 저장소 요청 거부" } });

async function readBody(request, maximum) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > maximum) throw new Error("QA_STORE_BODY_LIMIT");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

/** SDK 클라이언트 토큰을 검증해 허용 범위를 돌려줍니다. */
function clientGrant(token, serverToken, storeId) {
  const prefix = `vercel_blob_client_${storeId}_`;
  if (!token.startsWith(prefix)) return null;
  const secured = Buffer.from(token.slice(prefix.length), "base64").toString("utf8");
  const separator = secured.indexOf(".");
  const signature = secured.slice(0, separator);
  const encoded = secured.slice(separator + 1);
  const expected = createHmac("sha256", serverToken).update(encoded).digest("hex");
  if (!/^[a-f0-9]{64}$/.test(signature)) return null;
  if (!timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null;
  const payload = JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
  return payload.validUntil > Date.now() ? payload : null;
}

export async function createCrossStore({ host, token }) {
  if (!/^[a-z0-9-]+\.private\.blob\.vercel-storage\.com$/.test(host)) {
    throw new Error("QA_STORE_CONFIG");
  }
  const storeId = host.split(".")[0];
  const objects = new Map();
  const metadata = (key, record) => ({
    url: `https://${host}/${key}`,
    downloadUrl: `https://${host}/${key}?download=1`,
    pathname: key,
    contentType: record.contentType,
    contentDisposition: "attachment",
    cacheControl: "private, no-store",
    size: record.bytes.length,
    uploadedAt: record.uploadedAt,
    etag: record.etag,
  });
  /** 경로 또는 같은 저장소 URL만 객체 키로 받습니다. */
  const keyOf = (value) => {
    if (!value) return null;
    if (!value.startsWith("https://")) return value;
    const url = new URL(value);
    return url.host === host ? decodeURIComponent(url.pathname.slice(1)) : null;
  };

  async function handle(request, response) {
    const source = request.headers["x-hra-test-blob-origin"];
    const url = new URL(request.url, "http://localhost");
    const api = source === "https://vercel.com" && url.pathname.startsWith("/api/blob");
    const bearer = request.headers.authorization?.replace(/^Bearer /, "") ?? "";
    if (request.method === "OPTIONS") {
      response.writeHead(204);
      return response.end();
    }
    if (api && request.method === "PUT") {
      const key = url.searchParams.get("pathname");
      const grant = key ? clientGrant(bearer, token, storeId) : null;
      const contentType = request.headers["x-content-type"];
      if (
        !grant ||
        grant.pathname !== key ||
        request.headers["x-vercel-blob-access"] !== "private" ||
        (grant.allowedContentTypes && !grant.allowedContentTypes.includes(contentType)) ||
        objects.has(key)
      ) {
        request.resume();
        return deny(response);
      }
      const bytes = await readBody(request, grant.maximumSizeInBytes ?? maximumBytes);
      const record = {
        bytes,
        contentType,
        etag: `"${createHash("sha256").update(bytes).digest("hex")}"`,
        uploadedAt: new Date().toISOString(),
      };
      objects.set(key, record);
      return reply(response, 200, metadata(key, record));
    }
    if (api && request.method === "POST" && url.pathname === "/api/blob/delete") {
      if (bearer !== token) return deny(response);
      const body = JSON.parse((await readBody(request, 16_384)).toString("utf8"));
      for (const value of body.urls) objects.delete(keyOf(value));
      return reply(response, 200, {});
    }
    const head = api && request.method === "GET";
    const read = source === `https://${host}` && request.method === "GET";
    if ((!head && !read) || bearer !== token) {
      request.resume();
      return deny(response);
    }
    const key = head
      ? keyOf(url.searchParams.get("url"))
      : decodeURIComponent(url.pathname.slice(1));
    const record = key ? objects.get(key) : null;
    if (!record) return deny(response, 404, "not_found");
    if (head) return reply(response, 200, metadata(key, record));
    const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? "");
    const bytes = range
      ? record.bytes.subarray(Number(range[1]), Number(range[2]) + 1)
      : record.bytes;
    response.writeHead(range ? 206 : 200, {
      "Content-Type": record.contentType,
      "Content-Length": String(bytes.length),
      "Content-Disposition": "attachment",
      "Cache-Control": "private, no-store",
      "Last-Modified": new Date(record.uploadedAt).toUTCString(),
      ETag: record.etag,
    });
    response.end(bytes);
  }

  const listener = (request, response) => {
    response.setHeader("Access-Control-Allow-Origin", request.headers.origin ?? "null");
    response.setHeader("Access-Control-Allow-Methods", "PUT, GET, POST, OPTIONS");
    response.setHeader(
      "Access-Control-Allow-Headers",
      request.headers["access-control-request-headers"] ?? "authorization, content-type",
    );
    handle(request, response).catch(() => {
      if (!response.headersSent) deny(response, 400);
      else response.destroy();
    });
  };
  const server = createServer(listener);
  const secure = createSecureServer({ ...academicGateTls(), allowHTTP1: true }, listener);
  const sessions = new Set();
  secure.on("session", (session) => {
    sessions.add(session);
    session.once("close", () => sessions.delete(session));
  });
  for (const active of [server, secure]) {
    await new Promise((resolve) => active.listen(0, "127.0.0.1", resolve));
  }
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    browserOrigin: `https://127.0.0.1:${secure.address().port}`,
    async close() {
      for (const session of sessions) session.destroy();
      for (const active of [secure, server]) {
        active.closeAllConnections?.();
        await new Promise((resolve) => active.close(resolve));
      }
    },
  };
}
