/**
 * QA 격리 서버에만 NODE_OPTIONS --import로 로드합니다(운영 코드에서 import하지 않습니다).
 * - DB: 기존 QA 전송기(단일·배치)로 임시 PostgreSQL에만 보냅니다.
 * - 파일: 학사 업로드는 loopback private 저장소, 자료 다운로드는 고정 합성 PDF로 응답합니다.
 * - 네트워크: loopback과 유닉스 소켓 밖의 연결은 fetch·undici·소켓 모두에서 차단합니다.
 */
import { Socket } from "node:net";
import { installAcademicGateNetwork } from "../academic-g1-network.mjs";
import { createPsqlBatchTransport } from "../neon-psql-batch-transport.mjs";
import { createPsqlTransport, qaDatabaseUrl, qaNeonEndpoint } from "../neon-psql-transport.mjs";
import { resourceQaPdfBytes } from "../resource-qa-pdf.mjs";

// 격리 클러스터 표식·소켓이 없으면 여기서 실패하므로 다른 대상에는 로드할 수 없습니다.
const execute = createPsqlTransport(process.env);
const executeBatch = createPsqlBatchTransport(process.env);
const nativeFetch = globalThis.fetch;
const blocked = (code) => console.error(`QA_G1_NETWORK_BLOCKED:${code}`);
const loopback = new Set(["127.0.0.1", "localhost", "::1"]);

const connect = Socket.prototype.connect;
Socket.prototype.connect = function (...args) {
  const values = Array.isArray(args[0]) ? args[0] : args;
  const first = values[0];
  let options;
  if (first !== null && typeof first === "object") options = first;
  else if (typeof first === "string" && !/^\d+$/.test(first)) options = { path: first };
  else options = { host: typeof values[1] === "string" ? values[1] : "localhost" };
  if (options.path === undefined && !loopback.has(options.host ?? "localhost")) {
    blocked("SOCKET");
    throw new Error("QA_NETWORK_BLOCKED");
  }
  return connect.apply(this, args);
};

installAcademicGateNetwork({
  appOrigin: process.env.HRA_G1_APP_ORIGIN,
  storeOrigin: process.env.HRA_G1_STORE_ORIGIN,
  blobHost: process.env.ACADEMIC_SUBMISSION_BLOB_HOST,
  onBlocked: blocked,
});

async function database(headers, options) {
  if (headers.get("Neon-Connection-String") !== qaDatabaseUrl || options.method !== "POST") {
    blocked("DATABASE");
    throw new Error("QA DB 요청의 실행 범위가 일치하지 않습니다.");
  }
  try {
    const payload = JSON.parse(options.body);
    return Response.json(
      await (payload.queries ? executeBatch(payload, headers) : execute(payload)),
    );
  } catch (error) {
    // SQL·원문 오류는 출력하지 않고 SQLSTATE만 남깁니다.
    const code = /^[0-9A-Z]{5}$/.test(error?.code) ? error.code : "QA_TRANSPORT_ERROR";
    const constraint = /^[a-z_][a-z0-9_]{0,62}$/.test(error?.constraint) ? error.constraint : null;
    const message =
      code === "P0001" && /^[a-z][a-z0-9_]{2,100}$/.test(error?.message)
        ? error.message
        : "격리 QA 데이터베이스 요청 실패";
    console.error(`QA_TRANSPORT_FAILURE:${code}`);
    return Response.json({ message, code, ...(constraint ? { constraint } : {}) }, { status: 400 });
  }
}

globalThis.fetch = async (input, options = {}) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const headers = new Headers(
    options.headers || (input instanceof Request ? input.headers : undefined),
  );
  if (url.href === qaNeonEndpoint) return database(headers, options);
  // next dev의 버전·취약점 확인은 밖으로 보내지 않고 "없음"으로 답합니다. 실행 중 다른 주소는 차단합니다.
  if (process.env.NODE_ENV === "development" && url.hostname === "registry.npmjs.org") {
    return new Response(null, { status: 404 });
  }
  if (headers.has("Neon-Connection-String")) {
    blocked("DATABASE");
    throw new Error("QA에서 외부 DB 연결을 차단했습니다.");
  }
  if (url.hostname === process.env.RESOURCE_PRIVATE_BLOB_HOST) {
    const method = options.method ?? (input instanceof Request ? input.method : "GET");
    const authorized =
      headers.get("authorization") === `Bearer ${process.env.RESOURCE_PRIVATE_READ_WRITE_TOKEN}`;
    if (method !== "GET" || !authorized) return new Response(null, { status: 403 });
    const bytes = resourceQaPdfBytes();
    return new Response(bytes, {
      headers: {
        "content-type": "application/pdf",
        "content-length": String(bytes.length),
        etag: '"qa"',
      },
    });
  }
  return nativeFetch(input, options);
};
