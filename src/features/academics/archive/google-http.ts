/**
 * Google REST 읽기 요청 공통 처리: 고정 호스트, redirect 차단, timeout, 제한된 재시도, 고정 오류.
 * 전송 계층(fetch)과 대기 함수는 주입할 수 있어 시험은 실제 네트워크를 쓰지 않습니다.
 */
import "server-only";
import { ArchiveError } from "./contracts";

export type Transport = (url: string, init: RequestInit) => Promise<Response>;
export interface AccessTokenProvider {
  getAccessToken(signal?: AbortSignal): Promise<string>;
  /** 공급자가 401을 돌려주면 보관한 토큰을 버립니다. */
  invalidate?(): void;
}
export interface GoogleHttpOptions {
  tokens: AccessTokenProvider;
  transport?: Transport;
  /** 응답 헤더(JSON은 본문까지)를 기다리는 시간 */
  timeoutMs?: number;
  maxAttempts?: number;
  sleep?: (ms: number) => Promise<void>;
  /** JSON 응답 본문 상한 */
  maxJsonBytes?: number;
}

const DEFAULT_MAX_JSON_BYTES = 20 * 1024 * 1024;
const MAX_ERROR_BYTES = 64 * 1024;

const ALLOWED_ORIGINS = new Set([
  "https://sheets.googleapis.com",
  "https://www.googleapis.com",
  "https://oauth2.googleapis.com",
]);
const RETRY_REASONS = new Set(["rateLimitExceeded", "userRateLimitExceeded"]);
const QUOTA_REASONS = new Set(["dailyLimitExceeded", "downloadQuotaExceeded"]);

/** 상한을 넘으면 연결을 끊고 실패합니다. 전체를 먼저 받은 뒤 검사하지 않습니다. */
async function readText(response: Response, limit: number): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  for (let size = 0; ;) {
    const next = await reader.read();
    if (next.done) return Buffer.concat(chunks).toString("utf8");
    size += next.value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      throw new ArchiveError("LIMIT_EXCEEDED");
    }
    chunks.push(next.value);
  }
}

/** 재시도 대기 중에도 호출자가 중단할 수 있습니다. */
function pause(ms: number, signal?: AbortSignal, sleep?: GoogleHttpOptions["sleep"]) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new ArchiveError("ABORTED"));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      done();
      reject(new ArchiveError("ABORTED"));
    };
    const finish = () => {
      done();
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    if (sleep) sleep(ms).then(finish, reject);
    else timer = setTimeout(finish, ms);
  });
}

async function errorReasons(response: Response): Promise<string[]> {
  try {
    const body = JSON.parse(await readText(response, MAX_ERROR_BYTES)) as {
      error?: { errors?: { reason?: unknown }[] };
    };
    return (body.error?.errors ?? []).map((item) => String(item.reason));
  } catch {
    return []; // 본문이 없거나 JSON이 아니면 상태 코드만으로 분류합니다.
  }
}

async function classify(response: Response): Promise<{ error: ArchiveError; retry: boolean }> {
  const status = response.status;
  const fail = (code: ArchiveError["code"], retry = false) => ({
    error: new ArchiveError(code),
    retry,
  });
  if (status >= 300 && status < 400) return fail("REDIRECT_BLOCKED");
  if (status === 401) return fail("AUTH_FAILED");
  if (status === 403) {
    const reasons = await errorReasons(response);
    if (reasons.some((reason) => RETRY_REASONS.has(reason))) return fail("RATE_LIMITED", true);
    // 일일·파일별 다운로드 할당량은 권한 철회가 아니며 곧바로 재시도하지 않습니다.
    if (reasons.some((reason) => QUOTA_REASONS.has(reason))) return fail("RATE_LIMITED");
    return fail("PERMISSION_DENIED");
  }
  if (status === 404) return fail("NOT_FOUND");
  if (status === 429) return fail("RATE_LIMITED", true);
  if (status >= 500) return fail("UNAVAILABLE", true);
  return fail("INVALID_RESPONSE");
}

/** 성공 응답을 `read`로 소비할 때까지 timeout을 적용합니다. 그 뒤 스트림은 호출자가 관리합니다. */
export async function googleRequest<T>(
  options: GoogleHttpOptions,
  url: string,
  read: (response: Response) => Promise<T>,
  init: { signal?: AbortSignal; method?: string; body?: string; anonymous?: boolean } = {},
): Promise<T> {
  if (!ALLOWED_ORIGINS.has(new URL(url).origin)) throw new ArchiveError("REDIRECT_BLOCKED");
  const transport = options.transport ?? fetch;
  const maxAttempts = options.maxAttempts ?? 3;
  for (let attempt = 1; ; attempt++) {
    if (init.signal?.aborted) throw new ArchiveError("ABORTED");
    const headers: Record<string, string> = {};
    if (!init.anonymous)
      headers.Authorization = `Bearer ${await options.tokens.getAccessToken(init.signal)}`;
    if (init.body) headers["Content-Type"] = "application/x-www-form-urlencoded";
    const controller = new AbortController();
    let timedOut = false;
    const abort = () => controller.abort();
    init.signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      abort();
    }, options.timeoutMs ?? 15_000);
    let failure: { error: ArchiveError; retry: boolean };
    let delay = 500 * 2 ** (attempt - 1);
    try {
      const response = await transport(url, {
        method: init.method ?? "GET",
        body: init.body,
        headers,
        redirect: "manual",
        cache: "no-store",
        signal: controller.signal,
      });
      if (response.ok && !response.redirected) return await read(response);
      if (response.status === 401) options.tokens.invalidate?.();
      failure = await classify(response);
      // 오류 본문을 읽는 중의 timeout·중단을 권한 거부로 보고하지 않습니다.
      if (controller.signal.aborted) throw new Error("aborted");
      const retryAfter = Number(response.headers.get("retry-after"));
      if (retryAfter > 0) delay = Math.min(retryAfter * 1000, 10_000);
      await response.body?.cancel().catch(() => undefined);
    } catch (error) {
      if (error instanceof ArchiveError) throw error;
      const code = init.signal?.aborted ? "ABORTED" : timedOut ? "TIMEOUT" : "UNAVAILABLE";
      failure = { error: new ArchiveError(code), retry: code !== "ABORTED" };
    } finally {
      clearTimeout(timer);
      init.signal?.removeEventListener("abort", abort);
    }
    if (!failure.retry || attempt >= maxAttempts) throw failure.error;
    await pause(delay, init.signal, options.sleep);
  }
}

export async function googleJson(
  options: GoogleHttpOptions,
  url: string,
  init: Parameters<typeof googleRequest>[3] = {},
): Promise<unknown> {
  return googleRequest(
    options,
    url,
    async (response) => {
      const text = await readText(response, options.maxJsonBytes ?? DEFAULT_MAX_JSON_BYTES);
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw new ArchiveError("INVALID_RESPONSE");
      }
    },
    init,
  );
}
