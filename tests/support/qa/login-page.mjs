/**
 * QA 격리 서버 전용 일반 회원 비밀번호 로그인 화면입니다(`/__qa/login`).
 *
 * 앱(src/)에는 이 경로가 없습니다. 격리 실행기가 NODE_OPTIONS로 불러온 preload만 이 화면을 붙이므로
 * 배포물·일반 `next start`에는 도달할 경로가 없습니다. 화면은 앱의 실제 Auth.js CSRF·credentials
 * 경로만 호출하며 세션을 직접 만들지 않습니다(bcrypt·요청 제한·세션 버전·인가는 그대로입니다).
 */
import { randomBytes } from "node:crypto";
import { Server } from "node:http";
import { qaDatabaseUrl } from "../neon-psql-transport.mjs";
import { personas } from "./personas.mjs";

export const qaLoginPath = "/__qa/login";

const loopbackHost = /^(?:127\.0\.0\.1|localhost):[0-9]{4,5}$/;
const loopbackAddress = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

const labels = {
  studentA: "학생 A(20기)",
  peerA: "학생 B(20기, A와 같은 기수)",
  studentB: "학생 C(21기, 다른 기수)",
  faculty: "교수",
  manager: "학사 승인자",
  admin: "홈페이지 관리자(학사 승인 권한 없음)",
  pending: "승인 대기",
  unassigned: "기수 미배정 회원",
};

/**
 * 격리 조건을 하나라도 확인하지 못하면 예외를 던져 서버 시작 자체를 실패시킵니다.
 * 격리 클러스터의 표식·소켓 검증은 preload의 createPsqlTransport가 먼저 수행합니다.
 */
export function assertQaLoginScope(environment) {
  const origin = /^http:\/\/127\.0\.0\.1:([0-9]{4,5})$/.exec(environment.HRA_G1_APP_ORIGIN ?? "");
  if (
    environment.VERCEL !== undefined ||
    environment.VERCEL_ENV !== undefined ||
    environment.DATABASE_URL !== qaDatabaseUrl ||
    !environment.HRA_RESOURCE_QA_ROOT ||
    !origin
  ) {
    throw new Error("QA_LOGIN_SCOPE");
  }
  return Number(origin[1]);
}

/** 화면에는 합성 이메일만 담고 비밀번호는 담지 않습니다. */
function page(nonce) {
  const options = Object.entries(personas)
    .map(
      ([name, user]) =>
        `<li><button type="button" data-email="${user.email}">${labels[name] ?? name}</button></li>`,
    )
    .join("");
  return `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>격리 QA 로그인</title>
<style nonce="${nonce}">
body{font-family:system-ui,sans-serif;max-width:28rem;margin:0 auto;padding:1rem;color:#1a1a1a}
input,button{font:inherit;min-height:44px;box-sizing:border-box}
input{width:100%;margin-bottom:.75rem;padding:0 .5rem}
button{cursor:pointer;padding:0 .75rem}
ul{list-style:none;padding:0}
li button{width:100%;text-align:left;margin-bottom:.25rem}
</style>
</head>
<body>
<h1>격리 QA 로그인</h1>
<p>합성 계정 전용입니다. 실제 계정과 비밀번호를 입력하지 마세요.</p>
<p id="current">로그인 상태를 확인하는 중입니다.</p>
<button type="button" id="logout" hidden>로그아웃</button>
<form id="login" method="post" action="/api/auth/callback/credentials">
<label for="email">이메일</label>
<input id="email" name="email" type="email" required autocomplete="off">
<label for="password">비밀번호</label>
<input id="password" name="password" type="password" required autocomplete="off">
<button type="submit" id="submit" disabled>로그인</button>
<p id="message" role="alert"></p>
</form>
<h2>합성 계정 선택</h2>
<ul>${options}</ul>
<script nonce="${nonce}">
const byId = (id) => document.getElementById(id);
const requested = new URLSearchParams(location.search).get("callbackUrl") || "/";
// 이 서버 안의 경로만 복귀 대상으로 씁니다. 경로가 //로 시작할 수 있어 항상 origin을 붙인 절대 주소로 이동합니다.
let next = location.origin + "/";
try {
  const target = new URL(requested, location.origin);
  if (target.origin === location.origin) next = location.origin + target.pathname + target.search;
} catch {
  // 해석할 수 없는 주소는 첫 화면으로 보냅니다.
}
async function post(path, values) {
  const { csrfToken } = await (await fetch("/api/auth/csrf")).json();
  return fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Auth-Return-Redirect": "1" },
    body: new URLSearchParams({ ...values, csrfToken }),
  });
}
async function refresh() {
  const session = await (await fetch("/api/auth/session")).json();
  byId("current").textContent = session?.user
    ? "현재 로그인: " + (session.user.email || session.user.name) + " (" + session.user.role + ")"
    : "로그인하지 않았습니다.";
  byId("logout").hidden = !session?.user;
}
byId("login").addEventListener("submit", async (event) => {
  event.preventDefault();
  byId("submit").disabled = true;
  byId("message").textContent = "";
  const response = await post("/api/auth/callback/credentials", {
    email: byId("email").value,
    password: byId("password").value,
    callbackUrl: next,
  });
  const result = await response.json();
  if (!response.ok || new URL(result.url, location.origin).searchParams.has("error")) {
    byId("message").textContent = "로그인하지 못했습니다. 계정·비밀번호 또는 요청 제한을 확인하세요.";
    byId("submit").disabled = false;
    return;
  }
  location.assign(next);
});
byId("logout").addEventListener("click", async () => {
  await post("/api/auth/signout", { callbackUrl: location.origin + "/" });
  await refresh();
});
for (const button of document.querySelectorAll("button[data-email]")) {
  button.addEventListener("click", () => {
    byId("email").value = button.dataset.email;
    byId("password").focus();
  });
}
byId("submit").disabled = false;
refresh();
</script>
</body>
</html>`;
}

/**
 * 앱 서버의 요청 중 이 경로만 가로챕니다. 실행기가 검증한 포트·loopback 연결·loopback Host가 아니면
 * 가로채지 않아 앱의 404가 됩니다(Host 확인은 DNS rebinding을 막습니다).
 */
export function installQaLoginPage(environment) {
  const port = assertQaLoginScope(environment);
  const emit = Server.prototype.emit;
  Server.prototype.emit = function (event, ...args) {
    const [request, response] = args;
    if (
      event === "request" &&
      request.method === "GET" &&
      request.url.split("?", 1)[0] === qaLoginPath &&
      request.socket.localPort === port &&
      loopbackAddress.has(request.socket.remoteAddress) &&
      loopbackHost.test(request.headers.host ?? "")
    ) {
      const nonce = randomBytes(16).toString("base64");
      response.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "X-Robots-Tag": "noindex, nofollow",
      });
      response.end(page(nonce));
      return true;
    }
    return emit.call(this, event, ...args);
  };
}
