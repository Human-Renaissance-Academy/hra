/**
 * Google REST 읽기 요청 공통 처리: 고정 호스트, redirect 차단, timeout, 제한된 재시도, 고정 오류.
 * 전송 계층(fetch)과 대기 함수는 주입할 수 있어 시험은 실제 네트워크를 쓰지 않습니다.
 */
import "server-only";
import { ArchiveError } from "./contracts";

export type Transport = (url: string, init: RequestInit) => Promise<Response>;
export interface AccessTokenProvider {
  getAccessToken(signal?: AbortSignal): Promise<string>;
}
export interface GoogleHttpOptions {
  tokens: AccessTokenProvider;
  transport?: Transport;
  /** 응답 헤더(JSON은 본문까지)를 기다리는 시간 */
  timeoutMs?: number;
  maxAttempts?: number;
  sleep?: (ms: number) => Promise<void>;
}

const ALLOWED_ORIGINS = new Set([
  "https://sheets.googleapis.com",
  "https://www.googleapis.com",
  "https://oauth2.googleapis.com",
]);
const RETRY_REASONS = new Set(["rateLimitExceeded", "userRateLimitExceeded"]);

async function errorReasons(response: Response): Promise<string[]> {
  try {
    const body = (await response.json()) as { error?: { errors?: { reason?: unknown }[] } };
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
    if (reasons.includes("dailyLimitExceeded")) return fail("RATE_LIMITED");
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
  const sleep = options.sleep ?? ((ms) => new Promise<void>((done) => setTimeout(done, ms)));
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
      failure = await classify(response);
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
    await sleep(delay);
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
      const text = await response.text();
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw new ArchiveError("INVALID_RESPONSE");
      }
    },
    init,
  );
}
