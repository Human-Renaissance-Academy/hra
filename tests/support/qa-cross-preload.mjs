/**
 * QA 격리 서버의 자료실 비공개 저장소 요청만 loopback 교차 저장소로 보냅니다.
 * qa/preload.mjs 뒤에 로드합니다. 나머지 요청은 기존 차단 경계를 그대로 지납니다.
 * 저장소에 없는 객체(fixture의 고정 행)는 기존 고정 합성 PDF 응답으로 되돌립니다.
 */
import { Agent, Dispatcher, getGlobalDispatcher, setGlobalDispatcher } from "undici";
import { allowLoopbackPort } from "./qa/loopback-guard.mjs";

// 저장소 주소는 실행기가 이 모듈의 import URL에 붙여 넘깁니다(환경변수 계약을 늘리지 않습니다).
const store = new URL(import.meta.url).searchParams.get("store");
const host = process.env.RESOURCE_PRIVATE_BLOB_HOST;
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(store ?? "") || !host?.startsWith("qaresource.")) {
  throw new Error("QA_CROSS_SCOPE");
}
allowLoopbackPort(new URL(store).port);
const previous = getGlobalDispatcher();
const agent = new Agent();
const resourceToken = /Bearer vercel_blob_(?:rw|client)_qaresource_/;

/** undici의 배열·객체 헤더를 Headers로 통일합니다. */
function toHeaders(input) {
  if (Array.isArray(input) && typeof input[0] === "string") {
    const headers = new Headers();
    for (let index = 0; index < input.length; index += 2)
      headers.append(input[index], input[index + 1]);
    return headers;
  }
  return new Headers(input);
}

class CrossDispatcher extends Dispatcher {
  dispatch(options, handler) {
    const url = new URL(options.path, String(options.origin));
    if (url.origin === store) return agent.dispatch(options, handler);
    const headers = toHeaders(options.headers);
    const provider =
      (url.origin === "https://vercel.com" &&
        url.pathname.startsWith("/api/blob") &&
        resourceToken.test(headers.get("authorization") ?? "")) ||
      url.host === host;
    if (!provider) return previous.dispatch(options, handler);
    headers.delete("host");
    headers.set("x-hra-test-blob-origin", url.origin);
    return agent.dispatch(
      {
        ...options,
        origin: store,
        path: `${url.pathname}${url.search}`,
        headers: [...headers].flat(),
      },
      handler,
    );
  }
  close(callback) {
    return callback ? previous.close(callback) : previous.close();
  }
  destroy(error, callback) {
    return previous.destroy(error, callback);
  }
}
setGlobalDispatcher(new CrossDispatcher());

const fallback = globalThis.fetch;
globalThis.fetch = async (input, options = {}) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname !== host) return fallback(input, options);
  const headers = new Headers(
    options.headers || (input instanceof Request ? input.headers : undefined),
  );
  headers.set("x-hra-test-blob-origin", url.origin);
  const response = await fallback(`${store}${url.pathname}${url.search}`, {
    method: options.method ?? "GET",
    headers,
    signal: options.signal,
  });
  return response.status === 404 ? fallback(input, options) : response;
};
