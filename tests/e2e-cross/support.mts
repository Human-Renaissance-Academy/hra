/**
 * Web(실제 Chromium·쿠키)과 모바일(apps/mobile의 실제 클라이언트 코드·Bearer)을 같은 격리 서버에 연결합니다.
 * 모바일 쪽은 Node에서 실행하는 클라이언트 계약 검증이며 실기기 화면 검증이 아닙니다.
 */
import { createHash } from "node:crypto";
import { expect, type Browser, type BrowserContext, type Route } from "@playwright/test";
import { createApiClient } from "../../apps/mobile/src/api/client";
import { createAuthApi } from "../../apps/mobile/src/auth/auth-api";
import { SessionManager } from "../../apps/mobile/src/auth/session-manager";
import type { StoredSession, TokenStore } from "../../apps/mobile/src/auth/types";
import type {
  ResumeRecord,
  ResumeStore,
} from "../../apps/mobile/src/features/submission/resume-store";
import { startBrowserBoundary } from "../support/qa/browser-boundary.mjs";
import { academicG1Sql } from "../support/academic-g1-fixture.mjs";
import { installAcademicGateNetwork } from "../support/academic-g1-network.mjs";
import { personaPassword, personas } from "../support/qa/personas.mjs";

export const origin = process.env.HRA_G1_APP_ORIGIN ?? "";
export const sql = academicG1Sql(process.env) as (
  query: string,
  params?: unknown[],
) => Promise<string>;
export type Persona = keyof typeof personas;
export const digest = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");

/** 브라우저의 외부 요청은 두 loopback 저장소로만 보내고 나머지는 차단해 기록합니다. */
export const blockedBrowserHosts = new Set<string>();

/** 모바일 업로드(SDK 주소)를 loopback 학사 저장소로 보내는 Node 쪽 경계입니다. */
export function installMobileNetwork() {
  return installAcademicGateNetwork({
    appOrigin: origin,
    storeOrigin: process.env.HRA_G1_STORE_ORIGIN ?? "",
    blobHost: process.env.ACADEMIC_SUBMISSION_BLOB_HOST ?? "",
  });
}

let boundary: ReturnType<typeof startBrowserBoundary> | undefined;

/** 이 실행의 앱·두 저장소 host:port만 통과시킵니다. localhost는 아래 리다이렉트 때문에 같은 앱 포트만 더합니다. */
export function browserBoundary() {
  return (boundary ??= startBrowserBoundary([
    origin,
    origin.replace("127.0.0.1", "localhost"),
    process.env.HRA_CROSS_ACADEMIC_BROWSER_ORIGIN ?? "",
    process.env.HRA_CROSS_RESOURCE_BROWSER_ORIGIN ?? "",
  ]));
}

export async function closeBrowserBoundary() {
  await (await boundary)?.close();
  boundary = undefined;
}

async function routeBrowser(route: Route) {
  const request = route.request();
  const url = new URL(request.url());
  if (url.origin === origin) return route.continue();
  // Next는 127.0.0.1 요청의 절대 리다이렉트를 localhost로 바꿉니다. 격리 환경에서만 생기는 차이라 같은 경로로 되돌립니다.
  if (url.hostname === "localhost" && url.port === new URL(origin).port) {
    return route.fulfill({
      status: 307,
      headers: { location: `${origin}${url.pathname}${url.search}` },
    });
  }
  if (url.origin === "https://vercel.com" && url.pathname.startsWith("/api/blob")) {
    const headers = await request.allHeaders();
    const target = headers.authorization?.includes("_qaresource_")
      ? process.env.HRA_CROSS_RESOURCE_BROWSER_ORIGIN
      : process.env.HRA_CROSS_ACADEMIC_BROWSER_ORIGIN;
    delete headers.host;
    return route.continue({
      url: `${target}${url.pathname}${url.search}`,
      headers: { ...headers, "x-hra-test-blob-origin": url.origin },
    });
  }
  blockedBrowserHosts.add(url.hostname);
  return route.abort("blockedbyclient");
}

/** 빈 브라우저 컨텍스트(별도 쿠키 저장소)를 만듭니다. */
export async function anonymousWeb(browser: Browser): Promise<BrowserContext> {
  const context = await browser.newContext({
    ...(await browserBoundary()).contextOptions,
    baseURL: origin,
    ignoreHTTPSErrors: true,
    locale: "ko-KR",
  });
  await context.route("**/*", routeBrowser);
  return context;
}

/** 실제 Auth.js credentials 경로로 쿠키 세션을 만듭니다(일반 회원의 공개 화면은 소셜 전용). */
export async function signIn(context: BrowserContext, persona: Persona) {
  const csrf = await (await context.request.get("/api/auth/csrf")).json();
  await context.request.post("/api/auth/callback/credentials", {
    form: {
      csrfToken: csrf.csrfToken,
      email: personas[persona].email,
      password: personaPassword,
      callbackUrl: origin,
    },
    headers: { Origin: origin, "X-Auth-Return-Redirect": "1" },
    maxRedirects: 0,
  });
  expect(await webUserId(context)).toBe(personas[persona].id);
}

export async function web(browser: Browser, persona: Persona) {
  const context = await anonymousWeb(browser);
  await signIn(context, persona);
  return context;
}

export async function webUserId(context: BrowserContext): Promise<string | undefined> {
  const session = await (await context.request.get("/api/auth/session")).json();
  return session?.user?.id;
}

export function memoryResumeStore(): ResumeStore {
  let saved: ResumeRecord | null = null;
  return {
    read: async () => saved,
    write: async (value) => {
      saved = value;
    },
    clear: async () => {
      saved = null;
    },
  };
}

/** 앱과 같은 세션 관리자·API 클라이언트를 메모리 토큰 저장소로 조립합니다. */
export async function mobile(persona: Persona) {
  let saved: StoredSession | null = null;
  const store: TokenStore = {
    read: async () => saved,
    write: async (value) => {
      saved = value;
    },
    clear: async () => {
      saved = null;
    },
  };
  const api = createAuthApi(createApiClient({ baseUrl: origin }));
  const session = new SessionManager({ api, store });
  await session.login(personas[persona].email, personaPassword);
  return { session, store, client: createApiClient({ baseUrl: origin, session }) };
}

/** 모바일 요청의 상태 코드만 돌려줍니다. 성공은 200입니다. */
export async function status(call: Promise<unknown>): Promise<number> {
  try {
    await call;
    return 200;
  } catch (error) {
    return (error as { status: number }).status;
  }
}
