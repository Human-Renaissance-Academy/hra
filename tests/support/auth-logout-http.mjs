/**
 * Web 로그아웃 계약을 실제 production Next 서버에서 확인하는 HTTP 시나리오입니다.
 * scripts/verify-auth-proxy-http.mjs 가 격리 서버·DB를 준비해 호출합니다.
 *
 * - "route": 배포하는 앱의 `/api/auth/signout`
 * - "action": 시험 전용 harness 앱의 서버 액션 `signOut()` (앱에는 서버 액션 로그아웃이 없습니다)
 *
 * 늦은 응답은 로그아웃 전에 받은 Set-Cookie 를 로그아웃 뒤에 적용해 순서를 고정합니다.
 * 쿠키·토큰 값은 출력하지 않습니다.
 */
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { encode } from "@auth/core/jwt";
import { academicG1Actors } from "./academic-g1-fixture.mjs";
import { qaPassword } from "./resource-qa-postgres.mjs";

const MARKER = "hra.signed-out";
const PROTECTED = "/mypage/proxy-denial-probe/missing";

function check(condition, code) {
  if (!condition) throw new Error(`PROXY_${code}`);
}

/**
 * 시험 전용 앱을 만듭니다. 실제 src/lib(인증 설정)와 인증 route 를 그대로 복사하고
 * 서버 액션 로그아웃 페이지만 더합니다. 호출자가 빌드하고 끝나면 지웁니다.
 */
export function createActionHarness(root, directory) {
  cpSync(join(root, "src"), join(directory, "src"), {
    recursive: true,
    filter: (source) => !["app", "proxy.ts"].includes(relative(join(root, "src"), source)),
  });
  const files = {
    "package.json": JSON.stringify({ name: "qa-logout-action", private: true }),
    "next.config.mjs": `export default { turbopack: { root: ${JSON.stringify(root)} }, typescript: { ignoreBuildErrors: true } };\n`,
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        jsx: "preserve",
        moduleResolution: "bundler",
        module: "esnext",
        paths: { "@/*": ["./src/*"] },
      },
    }),
    "src/app/layout.tsx": `export default function Layout({ children }: { children: React.ReactNode }) {
  return <html lang="ko"><body>{children}</body></html>;
}
`,
    "src/app/page.tsx": `import { auth, signOut } from "@/lib/auth";

export const dynamic = "force-dynamic";

export default async function Page() {
  const session = await auth();
  async function logout() {
    "use server";
    await signOut({ redirectTo: "/" });
  }
  return (
    <form action={logout}>
      <p>{session?.user ? "QA_SIGNED_IN" : "QA_SIGNED_OUT"}</p>
      <button type="submit">로그아웃</button>
    </form>
  );
}
`,
  };
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(directory, name)), { recursive: true });
    writeFileSync(join(directory, name), content);
  }
  cpSync(join(root, "src/app/api/auth"), join(directory, "src/app/api/auth"), { recursive: true });
}

/** 브라우저처럼 쿠키를 보관합니다. 응답 쿠키는 apply 를 부를 때만 반영합니다. */
function createBrowser(server, jar = new Map()) {
  const secure = server.publicOrigin.startsWith("https:");
  const session = `${secure ? "__Secure-" : ""}authjs.session-token`;
  const browser = {
    jar,
    session,
    async request(path, init = {}) {
      return fetch(`${server.address}${path}`, {
        redirect: "manual",
        signal: AbortSignal.timeout(30_000),
        ...init,
        headers: {
          ...(secure ? { "x-forwarded-proto": "https" } : {}),
          cookie: [...jar].map(([name, value]) => `${name}=${value}`).join("; "),
          ...init.headers,
        },
      });
    },
    apply(lines) {
      for (const line of lines) {
        const pair = line.split(";")[0];
        const at = pair.indexOf("=");
        const value = pair.slice(at + 1);
        if (!value || /;\s*Max-Age=0(;|$)/i.test(line)) jar.delete(pair.slice(0, at));
        else jar.set(pair.slice(0, at), value);
      }
    },
    copy() {
      return createBrowser(server, new Map(jar));
    },
  };
  return browser;
}

async function csrf(browser) {
  const response = await browser.request("/api/auth/csrf");
  browser.apply(response.headers.getSetCookie());
  return (await response.json()).csrfToken;
}

async function login(server, browser) {
  const csrfToken = await csrf(browser);
  const response = await browser.request("/api/auth/callback/credentials", {
    method: "POST",
    headers: {
      origin: server.publicOrigin,
      "content-type": "application/x-www-form-urlencoded",
      "x-auth-return-redirect": "1",
    },
    body: new URLSearchParams({
      csrfToken,
      email: academicG1Actors.studentA.email,
      password: qaPassword,
      callbackUrl: server.publicOrigin,
    }).toString(),
  });
  browser.apply(response.headers.getSetCookie());
  await response.body?.cancel();
  check(browser.jar.has(browser.session), "LOGOUT_LOGIN");
}

/** 로그아웃을 보내고 응답의 Set-Cookie 를 적용하지 않은 채 돌려줍니다. */
async function signOut(server, browser) {
  if (server.kind === "route") {
    const csrfToken = await csrf(browser);
    const response = await browser.request("/api/auth/signout", {
      method: "POST",
      headers: {
        origin: server.publicOrigin,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ csrfToken }).toString(),
    });
    await response.body?.cancel();
    return response.headers.getSetCookie();
  }
  // JavaScript 없는 폼 제출과 같은 방식으로 서버 액션을 호출합니다.
  const page = await browser.request("/");
  const html = await page.text();
  const form = new FormData();
  for (const [input] of html.matchAll(/<input[^>]*type="hidden"[^>]*>/g)) {
    const name = input.match(/name="([^"]*)"/)?.[1];
    const value = input.match(/value="([^"]*)"/)?.[1] ?? "";
    if (name) form.append(name, value.replaceAll("&quot;", '"').replaceAll("&amp;", "&"));
  }
  check(
    [...form.keys()].some((name) => name.startsWith("$ACTION")),
    "LOGOUT_ACTION_FORM",
  );
  const response = await browser.request("/", {
    method: "POST",
    headers: { origin: server.publicOrigin },
    body: form,
  });
  await response.body?.cancel();
  check(response.status === 303, `LOGOUT_ACTION_HTTP_${response.status}`);
  return response.headers.getSetCookie();
}

/** 이 브라우저가 인증되는지를 route handler 와 서버 컴포넌트(또는 proxy) 경로에서 함께 확인합니다. */
async function signedIn(server, browser, code) {
  const session = await browser.request("/api/auth/session");
  const viaHandler = Boolean((await session.json())?.user);
  const results = [viaHandler];
  if (server.kind === "route") {
    const api = await browser.request("/api/v1/me");
    await api.body?.cancel();
    check([200, 401].includes(api.status), `${code}_API_${api.status}`);
    const page = await browser.request(PROTECTED);
    await page.body?.cancel();
    check([302, 404].includes(page.status), `${code}_PROXY_${page.status}`);
    results.push(api.status === 200, page.status === 404);
  } else {
    const page = await (await browser.request("/")).text();
    results.push(page.includes("QA_SIGNED_IN"));
    check(page.includes("QA_SIGNED_IN") || page.includes("QA_SIGNED_OUT"), `${code}_PAGE`);
  }
  check(new Set(results).size === 1, `${code}_PATHS_DISAGREE`);
  return viaHandler;
}

/** 한 응답에 세션 삭제(Max-Age=0)와 표식(HTTPS 면 Secure)이 함께 있어야 합니다. */
function checkLogoutCookies(server, browser, lines) {
  const deleted = lines.filter((line) => line.startsWith(`${browser.session}=;`)).at(-1);
  check(Boolean(deleted) && /;\s*Max-Age=0(;|$)/i.test(deleted), "LOGOUT_DELETE");
  const marker = lines.filter((line) => line.startsWith(`${MARKER}=`)).at(-1);
  check(
    Boolean(marker) &&
      /;\s*HttpOnly/i.test(marker) &&
      /;\s*Max-Age=2678400(;|$)/i.test(marker) &&
      /;\s*SameSite=Lax/i.test(marker),
    "LOGOUT_MARKER",
  );
  check(
    /;\s*Secure(;|$)/i.test(marker) === server.publicOrigin.startsWith("https:"),
    "LOGOUT_SECURE",
  );
}

export async function verifyLogout(server, secret) {
  const browser = createBrowser(server);
  const other = createBrowser(server);
  await login(server, browser);
  await login(server, other);
  let bearer;
  if (server.kind === "route") {
    const response = await fetch(`${server.address}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: academicG1Actors.studentA.email, password: qaPassword }),
    });
    check(response.status === 200, `LOGOUT_BEARER_LOGIN_${response.status}`);
    bearer = { authorization: `Bearer ${(await response.json()).session.accessToken}` };
  }

  // 로그아웃 전에 처리된 요청의 갱신 쿠키를 붙잡아 둡니다.
  const early = await browser.request("/api/auth/session");
  await early.body?.cancel();
  const late = early.headers.getSetCookie();
  check(
    late.some((line) => line.startsWith(`${browser.session}=ey`)),
    "LOGOUT_ROLLING",
  );

  const lines = await signOut(server, browser);
  checkLogoutCookies(server, browser, lines);
  browser.apply(lines);
  check(!browser.jar.has(browser.session), "LOGOUT_CLEARED");

  // 늦게 도착한 응답이 세션 쿠키를 되살려도 표식이 있으면 거절하고 지웁니다.
  browser.apply(late);
  check(browser.jar.has(browser.session), "LOGOUT_LATE_APPLIED");
  const resurrected = browser.copy();
  check(!(await signedIn(server, browser, "LOGOUT_REUSE")), "LOGOUT_REUSE");
  const cleanup = await browser.request("/api/auth/session");
  await cleanup.body?.cancel();
  browser.apply(cleanup.headers.getSetCookie());
  check(!browser.jar.has(browser.session), "LOGOUT_REUSE_CLEAR");

  // 계약의 경계: 표식을 받지 못했거나 잃은 곳의 사본은 유효합니다(서버 폐기 없음).
  const unmarked = resurrected.copy();
  unmarked.jar.delete(MARKER);
  check(await signedIn(server, unmarked, "LOGOUT_NO_MARKER"), "LOGOUT_NO_MARKER_SCOPE");

  check(await signedIn(server, other, "LOGOUT_OTHER"), "LOGOUT_OTHER_SESSION");
  if (bearer) {
    const response = await fetch(`${server.address}/api/v1/me`, { headers: bearer });
    await response.body?.cancel();
    check(response.status === 200, `LOGOUT_BEARER_${response.status}`);
  }
  await login(server, browser);
  check(await signedIn(server, browser, "LOGOUT_RELOGIN"), "LOGOUT_RELOGIN");

  // sid 도입 전에 발급한 형태의 토큰입니다.
  const { id } = academicG1Actors.studentA;
  const legacy = createBrowser(server);
  const token = await encode({
    token: { id, sub: id, sessionVersion: 0 },
    secret,
    salt: legacy.session,
  });
  legacy.jar.set(legacy.session, token);
  check(await signedIn(server, legacy, "LOGOUT_LEGACY"), "LOGOUT_LEGACY_BEFORE");
  legacy.apply(await signOut(server, legacy));
  legacy.jar.set(legacy.session, token);
  check(!(await signedIn(server, legacy, "LOGOUT_LEGACY")), "LOGOUT_LEGACY_REUSE");
  legacy.jar.delete(legacy.session);
  await login(server, legacy);
  check(await signedIn(server, legacy, "LOGOUT_LEGACY"), "LOGOUT_LEGACY_RELOGIN");
}

/**
 * 같은 브라우저의 두 로그아웃 응답이 같은 표식 값에서 출발하면 나중에 도착한 응답이
 * 표식을 덮어씁니다(병합하지 않음). 먼저 도착한 쪽의 세션 식별자는 목록에서 사라집니다.
 */
export async function verifyConcurrentLogout(server) {
  const first = createBrowser(server);
  const second = createBrowser(server);
  await login(server, first);
  await login(server, second);
  const responses = [await signOut(server, first.copy()), await signOut(server, second.copy())];
  for (const order of [
    [0, 1],
    [1, 0],
  ]) {
    const shared = createBrowser(server);
    for (const index of order) shared.apply(responses[index]);
    const marker = shared.jar.get(MARKER);
    for (const [index, source] of [first, second].entries()) {
      const reused = source.copy();
      reused.jar.set(MARKER, marker);
      const accepted = await signedIn(server, reused, "LOGOUT_ORDER");
      check(accepted === (index !== order[1]), "LOGOUT_ORDER_LAST_WINS");
    }
  }
}

/** 만료 시각이 지난 세션 JWT는 서명이 정상이어도 실제 서버가 거절해야 합니다. */
export async function verifyExpired(server, secret) {
  const { id } = academicG1Actors.studentA;
  const status = async (maxAge) => {
    const browser = createBrowser(server);
    browser.jar.set(
      browser.session,
      await encode({
        token: { id, sub: id, sessionVersion: 0 },
        secret,
        salt: browser.session,
        maxAge,
      }),
    );
    const response = await browser.request("/api/v1/me");
    await response.body?.cancel();
    return response.status;
  };
  // 같은 방식으로 만든 유효 토큰이 통과해야 아래 거절이 만료 때문임을 알 수 있습니다.
  check((await status(60)) === 200, "EXPIRED_CONTROL");
  // Auth.js의 복호화 허용 오차(15초)를 넘겨 만료시킵니다.
  check((await status(-60)) === 401, "EXPIRED_SESSION");
}
