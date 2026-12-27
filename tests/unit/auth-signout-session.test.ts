// @vitest-environment node
/**
 * 로그아웃한 세션이 다시 인증되지 않는지 확인하는 테스트입니다.
 *
 * auth.ts 의 실제 설정(콜백·이벤트)을 실제 Auth.js 코어에 연결해 로그인·로그아웃
 * 순서를 결정적으로 확인합니다. next-auth 의 Next 래퍼, next/headers,
 * DB·rate limit 만 대체합니다.
 */
import { Auth, type AuthConfig } from "@auth/core";
import { encode } from "@auth/core/jwt";
import { hashSync } from "bcryptjs";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Factory = (request?: NextRequest) => AuthConfig;

const state = vi.hoisted(() => ({
  factory: undefined as unknown,
  incoming: new Map<string, string>(),
  outgoing: [] as { name: string; value: string; options?: { secure?: boolean } }[],
  forwardedProto: "http",
}));

const userId = "11111111-1111-4111-8111-111111111111";

// next-auth 의 요청별 설정 handler 를 같은 방식으로 흉내 내고 실제 Auth.js 코어에 연결합니다.
vi.mock("next-auth", () => ({
  default: (factory: Factory) => {
    state.factory = factory;
    const handler = async (request: NextRequest) =>
      Auth(
        new Request(request.url, {
          method: request.method,
          headers: request.headers,
          body: request.method === "POST" ? await request.text() : undefined,
        }),
        {
          ...factory(request),
          secret: "synthetic-test-secret-value-32-characters",
          basePath: "/api/auth",
          trustHost: true,
        },
      );
    return { handlers: { GET: handler, POST: handler } };
  },
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const value = state.incoming.get(name);
      return value === undefined ? undefined : { name, value };
    },
    set: (name: string, value: string, options?: { secure?: boolean }) =>
      state.outgoing.push({ name, value, options }),
  }),
  headers: async () => new Headers({ "x-forwarded-proto": state.forwardedProto }),
}));
vi.mock("@/lib/db", () => ({
  db: {
    query: {
      users: {
        findFirst: async () => ({ id: userId, role: "MEMBER", name: "합성", sessionVersion: 0 }),
      },
    },
  },
}));
vi.mock("@/lib/rate-limit", () => ({
  reserveLoginAttempt: async () => ({ blocked: false, unavailable: false, reservationId: "r" }),
  releaseSuccessfulLogin: async () => undefined,
}));
vi.mock("@/lib/auth-credentials", () => ({
  findCredentialUser: async () => ({ id: userId, passwordHash: hashSync("synthetic-password", 4) }),
}));

const origin = "http://localhost";
// 위 next-auth 대체의 값과 같아야 합니다.
const secret = "synthetic-test-secret-value-32-characters";
const SESSION = "authjs.session-token";
type Jar = Map<string, string>;

/** 응답의 Set-Cookie 를 브라우저처럼 저장합니다. 빈 값은 삭제입니다. */
function store(jar: Jar, cookiesToApply: string[]) {
  for (const line of cookiesToApply) {
    const pair = line.split(";")[0];
    const at = pair.indexOf("=");
    const value = decodeURIComponent(pair.slice(at + 1));
    if (value) jar.set(pair.slice(0, at), value);
    else jar.delete(pair.slice(0, at));
  }
}

/**
 * auth.ts 가 내보낸 route handler 에 요청 하나를 보냅니다. 응답 쿠키는 저장하지 않고 돌려줍니다.
 * viaProxy 가 아니면 서버 컴포넌트 auth() 처럼 요청 객체 없는 설정으로 코어를 직접 호출합니다.
 */
async function send(jar: Jar, path: string, form?: Record<string, string>, viaProxy = true) {
  const headers = new Headers({
    cookie: [...jar].map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join("; "),
  });
  if (form) headers.set("content-type", "application/x-www-form-urlencoded");
  const init = {
    method: form ? "POST" : "GET",
    headers,
    body: form ? new URLSearchParams(form).toString() : undefined,
  };
  state.incoming = new Map(jar);
  state.outgoing = [];
  const { handlers } = await import("@/lib/auth");
  const request = new NextRequest(`${origin}${path}`, init);
  const response = viaProxy
    ? await handlers[form ? "POST" : "GET"](request)
    : await Auth(new Request(`${origin}${path}`, init), {
        ...(state.factory as Factory)(undefined),
        secret,
        basePath: "/api/auth",
        trustHost: true,
      });
  return { response, setCookies: response.headers.getSetCookie() };
}

async function csrf(jar: Jar) {
  const { response, setCookies } = await send(jar, "/api/auth/csrf");
  store(jar, setCookies);
  return ((await response.json()) as { csrfToken: string }).csrfToken;
}

async function login(jar: Jar) {
  const csrfToken = await csrf(jar);
  const { setCookies } = await send(jar, "/api/auth/callback/credentials", {
    csrfToken,
    email: "member@resource-qa.invalid",
    password: "synthetic-password",
  });
  store(jar, setCookies);
  expect(jar.has(SESSION)).toBe(true);
}

async function logout(jar: Jar) {
  const csrfToken = await csrf(jar);
  store(jar, (await send(jar, "/api/auth/signout", { csrfToken })).setCookies);
}

async function sessionUser(jar: Jar, viaProxy = true) {
  const { response } = await send(jar, "/api/auth/session", undefined, viaProxy);
  return ((await response.json()) as { user?: unknown } | null)?.user ?? null;
}

describe("로그아웃한 세션의 종료", () => {
  beforeEach(async () => {
    await import("@/lib/auth");
  });

  it("로그아웃한 세션의 쿠키는 인증하지 않고 지운다", async () => {
    const jar: Jar = new Map();
    await login(jar);
    // 로그아웃 전 요청은 rolling 재발급 쿠키를 그대로 받습니다.
    const earlier = await send(jar, "/api/auth/session");
    expect(earlier.setCookies.some((line) => line.startsWith(`${SESSION}=ey`))).toBe(true);

    await logout(jar);
    expect(jar.has(SESSION)).toBe(false);
    store(jar, earlier.setCookies);
    expect(jar.has(SESSION)).toBe(true);

    // proxy·route 경로와 서버 컴포넌트 auth() 경로 모두 거절해야 합니다.
    await expect(sessionUser(jar)).resolves.toBeNull();
    await expect(sessionUser(jar, false)).resolves.toBeNull();
    store(jar, (await send(jar, "/api/auth/session")).setCookies);
    expect(jar.has(SESSION)).toBe(false);
  });

  it("다시 로그인한 세션과 다른 브라우저 세션은 그대로 유지하고 갱신한다", async () => {
    const jar: Jar = new Map();
    const otherBrowser: Jar = new Map();
    await login(jar);
    await login(otherBrowser);
    await logout(jar);

    await expect(sessionUser(otherBrowser)).resolves.not.toBeNull();
    await login(jar);
    await expect(sessionUser(jar)).resolves.not.toBeNull();
    await expect(sessionUser(jar, false)).resolves.not.toBeNull();
  });

  it("식별자 도입 전에 발급한 세션도 로그아웃으로 끝나고 새 로그인은 된다", async () => {
    const legacy = await encode({
      token: { id: userId, sub: userId, sessionVersion: 0 },
      secret,
      salt: SESSION,
    });
    const jar: Jar = new Map([[SESSION, legacy]]);
    await expect(sessionUser(jar)).resolves.not.toBeNull();

    await logout(jar);
    jar.set(SESSION, legacy);
    await expect(sessionUser(jar)).resolves.toBeNull();

    await login(jar);
    await expect(sessionUser(jar)).resolves.not.toBeNull();
  });

  it("로그아웃 응답은 세션 쿠키를 Max-Age=0 으로 지우고 표식을 응답에 직접 싣는다", async () => {
    const jar: Jar = new Map();
    await login(jar);
    const csrfToken = await csrf(jar);
    const { setCookies } = await send(jar, "/api/auth/signout", { csrfToken });

    const cleared = setCookies.find((line) => line.startsWith(`${SESSION}=;`));
    expect(cleared).toMatch(/Max-Age=0/i);
    const marker = setCookies.find((line) => line.startsWith("hra.signed-out="));
    expect(marker).toMatch(/Max-Age=2678400; HttpOnly; SameSite=Lax$/);
    // cookies().set 은 Next 가 위 삭제 헤더를 다시 직렬화하게 만들므로 route 에서는 쓰지 않습니다.
    expect(state.outgoing).toEqual([]);
  });

  it("표식은 최근 로그아웃 10건만 보관해 그보다 오래된 세션 사본은 더 거절하지 않는다", async () => {
    const jar: Jar = new Map();
    await login(jar);
    const first = jar.get(SESSION)!;
    await logout(jar);
    for (let count = 1; count < 10; count += 1) {
      await login(jar);
      await logout(jar);
    }
    jar.set(SESSION, first);
    await expect(sessionUser(jar)).resolves.toBeNull();

    await login(jar);
    await logout(jar);
    jar.set(SESSION, first);
    await expect(sessionUser(jar)).resolves.not.toBeNull();
  });

  it.each([
    ["https", true],
    ["http", false],
  ])("요청 객체 없는 signOut 은 %s 에서 Secure=%s 로 기록한다", async (proto, secure) => {
    await import("@/lib/auth");
    state.forwardedProto = proto;
    state.incoming = new Map();
    state.outgoing = [];
    const events = (state.factory as Factory)(undefined).events;
    await events?.signOut?.({ token: { sid: "synthetic-sid" } });
    expect(state.outgoing).toEqual([
      expect.objectContaining({
        value: "synthetic-sid",
        options: expect.objectContaining({ secure }),
      }),
    ]);
  });
});
