/**
 * 겨울합숙 실습 서버(#660)에만 NODE_OPTIONS --import로 로드하는 fetch 어댑터입니다.
 *
 * 역할:
 * - 앱의 Neon HTTP 요청(단일·배치)을 기존 QA 전송기로 격리 PostgreSQL에 전달합니다.
 * - 합성 비공개 저장소의 파일 읽기는 고정 합성 PDF로 응답합니다. 실제 Blob에는 접속하지 않습니다.
 * - 그 밖의 DB·Blob 요청은 차단합니다. 운영 코드는 바꾸지 않습니다.
 */
import { createPsqlBatchTransport } from "./neon-psql-batch-transport.mjs";
import { createPsqlTransport, qaDatabaseUrl, qaNeonEndpoint } from "./neon-psql-transport.mjs";
import { practiceBlobHost, practiceBlobToken } from "./practice-fixture.mjs";
import { resourceQaPdfBytes } from "./resource-qa-pdf.mjs";

// 격리 클러스터 표식·소켓이 없으면 여기서 실패하므로 다른 대상에는 로드할 수 없습니다.
const execute = createPsqlTransport(process.env);
const executeBatch = createPsqlBatchTransport(process.env);
const nativeFetch = globalThis.fetch;

/** 실제 Neon 클라이언트가 해석할 수 있는 형태로만 오류를 돌려줍니다. */
async function database(headers, options) {
  if (headers.get("Neon-Connection-String") !== qaDatabaseUrl || options.method !== "POST") {
    throw new Error("실습 DB 요청의 실행 범위가 일치하지 않습니다.");
  }
  try {
    const payload = JSON.parse(options.body);
    return Response.json(
      await (payload.queries ? executeBatch(payload, headers) : execute(payload)),
    );
  } catch (error) {
    // SQL·원문 오류는 출력하지 않고 SQLSTATE만 남깁니다.
    const code = /^[0-9A-Z]{5}$/.test(error?.code) ? error.code : "QA_TRANSPORT_ERROR";
    console.error(`실습 DB 요청 실패: ${code}`);
    return Response.json(
      {
        message: error instanceof Error ? error.message : "실습 데이터베이스 요청 실패",
        code,
        ...(error?.constraint ? { constraint: error.constraint } : {}),
      },
      { status: 400 },
    );
  }
}

globalThis.fetch = async (input, options = {}) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const headers = new Headers(
    options.headers || (input instanceof Request ? input.headers : undefined),
  );
  if (url.href === qaNeonEndpoint) return database(headers, options);
  if (headers.has("Neon-Connection-String")) {
    throw new Error("실습 환경에서는 외부 DB에 연결할 수 없습니다.");
  }
  if (url.hostname === practiceBlobHost) {
    const method = options.method ?? (input instanceof Request ? input.method : "GET");
    if (method !== "GET" || headers.get("authorization") !== `Bearer ${practiceBlobToken}`) {
      return new Response(null, { status: 403 });
    }
    return new Response(resourceQaPdfBytes(), {
      headers: { "Content-Type": "application/pdf" },
    });
  }
  if (
    url.hostname.endsWith(".blob.vercel-storage.com") ||
    (url.hostname === "vercel.com" && url.pathname.startsWith("/api/blob"))
  ) {
    throw new Error("실습 환경에서는 외부 파일 저장소에 연결할 수 없습니다.");
  }
  return nativeFetch(input, options);
};
