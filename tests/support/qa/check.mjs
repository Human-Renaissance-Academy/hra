/**
 * 격리 환경의 계정 계약 확인: 모든 persona가 Web Cookie와 Mobile Bearer로 같은 주체가 되는지,
 * 자료 다운로드·과제 범위·학사 승인자 구분이 fixture 의도대로인지 실제 HTTP로 확인합니다.
 */
import { get as httpGet } from "node:http";
import { qaLoginPath } from "./login-page.mjs";
import { manualSampleTitles } from "./manual-samples.mjs";
import { personaPassword, personas, qaIds } from "./personas.mjs";

/** 실제 CSRF·credentials 경로의 Web 로그인입니다. 반환한 Cookie는 출력하지 않습니다. */
export async function webCookie(origin, name) {
  const pairs = new Map();
  const collect = (response) => {
    for (const entry of response.headers.getSetCookie()) {
      const pair = entry.split(";", 1)[0];
      pairs.set(pair.slice(0, pair.indexOf("=")), pair);
    }
  };
  const header = () => [...pairs.values()].join("; ");
  const csrf = await fetch(`${origin}/api/auth/csrf`, { redirect: "manual" });
  collect(csrf);
  const response = await fetch(`${origin}/api/auth/callback/credentials`, {
    method: "POST",
    redirect: "manual",
    headers: {
      Origin: origin,
      Cookie: header(),
      "Content-Type": "application/x-www-form-urlencoded",
      "X-Auth-Return-Redirect": "1",
    },
    body: new URLSearchParams({
      csrfToken: (await csrf.json()).csrfToken,
      email: personas[name].email,
      password: personaPassword,
      callbackUrl: origin,
    }),
  });
  collect(response);
  await response.body?.cancel();
  return header();
}

/** 모바일 로그인입니다. 반환한 토큰은 출력하지 않습니다. */
export async function mobileSession(origin, name) {
  const response = await fetch(`${origin}/api/v1/auth/login`, {
    method: "POST",
    redirect: "manual",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: personas[name].email, password: personaPassword }),
  });
  if (response.status !== 200) throw new Error(`QA_MOBILE_LOGIN_${response.status}`);
  return (await response.json()).session;
}

export async function runCheck(environment) {
  const { origin, cluster } = environment;
  let failed = 0;
  let total = 0;
  const report = (ok, label) => {
    total++;
    if (!ok) failed++;
    console.log(`${ok ? "PASS" : "FAIL"} ${label}`);
  };
  const get = (path, headers = {}) =>
    fetch(`${origin}${path}`, {
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(120_000),
    });
  const names = Object.keys(personas);
  const port = new URL(origin).port;
  // 일반 회원용 QA 로그인 화면: loopback Host에만 응답하고 비밀번호·스크립트 허용을 넓히지 않습니다.
  const loginPage = await fetch(environment.loginUrl);
  const loginHtml = await loginPage.text();
  report(
    loginPage.status === 200 &&
      loginHtml.includes(personas.studentA.email) &&
      !loginHtml.includes(personaPassword) &&
      loginPage.headers.get("content-security-policy").includes("default-src 'none'"),
    "QA 로그인 화면 제공",
  );
  const rebound = await new Promise((resolve, reject) => {
    httpGet(
      { host: "127.0.0.1", port, path: qaLoginPath, headers: { Host: `qa.invalid:${port}` } },
      (response) => {
        response.resume();
        resolve(response.statusCode);
      },
    ).on("error", reject);
  });
  report(rebound !== 200, "QA 로그인 화면은 loopback이 아닌 Host를 거부");
  const sessions = {};
  for (const name of names) {
    // 로그인 시도 예산은 persona 사이에서만 초기화합니다.
    cluster.sql("TRUNCATE rate_limit_events");
    const cookie = await webCookie(origin, name);
    const session = await mobileSession(origin, name);
    sessions[name] = { cookie, bearer: `Bearer ${session.accessToken}` };
    const web = await (await get("/api/auth/session", { Cookie: cookie })).json();
    const mobile = await get("/api/v1/me", { Authorization: sessions[name].bearer });
    const me = await mobile.text();
    report(
      web.user?.id === personas[name].id && mobile.status === 200 && me.includes(personas[name].id),
      `${name} Web Cookie·Mobile Bearer 동일 주체`,
    );
  }

  const download = (kind, id) => `/api/resources/${kind}/${id}/download`;
  const all = (value, overrides = {}) =>
    Object.fromEntries(names.map((name) => [name, overrides[name] ?? value]));
  const matrix = [
    [
      "회원용 강의자료",
      download("class-materials", qaIds.content.material),
      all(200, { pending: 307 }),
    ],
    [
      "교수용 강의자료",
      download("class-materials", qaIds.materialFaculty),
      all(404, { faculty: 200, manager: 200, admin: 200, pending: 307 }),
    ],
    [
      "20기 주차 텍스트",
      download("weekly-texts", qaIds.content.weekly),
      all(200, { studentB: 404, unassigned: 404, pending: 307 }),
    ],
    [
      "21기 주차 텍스트",
      download("weekly-texts", qaIds.weeklyOtherCohort),
      all(404, { studentB: 200, faculty: 200, manager: 200, admin: 200, pending: 307 }),
    ],
  ];
  for (const [label, path, expected] of matrix) {
    const actual = {};
    for (const name of names) {
      const response = await get(path, { Cookie: sessions[name].cookie });
      await response.body?.cancel();
      actual[name] = response.status;
    }
    const wrong = names.filter((name) => actual[name] !== expected[name]);
    report(
      wrong.length === 0,
      `${label} 다운로드 역할 행렬${wrong.map((name) => ` ${name}=${actual[name]}`).join("")}`,
    );
  }

  for (const [name, visible, hidden] of [
    ["studentA", qaIds.active, qaIds.other],
    ["studentB", qaIds.other, qaIds.active],
  ]) {
    for (const [kind, headers] of [
      ["Cookie", { Cookie: sessions[name].cookie }],
      ["Bearer", { Authorization: sessions[name].bearer }],
    ]) {
      const response = await get("/api/v1/assignments", headers);
      const body = await response.text();
      report(
        response.status === 200 && body.includes(visible) && !body.includes(hidden),
        `${name} 과제 목록 ${kind}: 본인 기수만`,
      );
    }
  }
  for (const [name, status] of [
    ["manager", 200],
    ["admin", 404],
  ]) {
    const response = await get("/admin/academics/assignments", { Cookie: sessions[name].cookie });
    await response.body?.cancel();
    report(
      status === 200 ? response.status === 200 : response.status !== 200,
      `${name} 학사 과제 관리 화면 ${status === 200 ? "허용" : "거부"}`,
    );
  }
  if (environment.manual) {
    // 수동 QA 표본의 제출 파일은 본인만 앱의 보호 다운로드로 받습니다.
    const [submission, fileId] = cluster
      .sql(
        `SELECT s.id||' '||f.id FROM assignment_submissions s
         JOIN assignment_submission_files f ON f.submission_id=s.id
         JOIN assignments a ON a.id=(SELECT assignment_id FROM assignment_targets WHERE id=s.assignment_target_id)
         WHERE a.title='${manualSampleTitles.open}'`,
      )
      .split(" ");
    for (const [name, status] of [
      ["studentA", 200],
      ["peerA", 404],
    ]) {
      const response = await get(`/api/academic/submissions/${submission}/file/${fileId}`, {
        Cookie: sessions[name].cookie,
      });
      await response.body?.cancel();
      report(response.status === status, `${name} 수동 표본 제출 파일 ${response.status}`);
    }
  }
  console.log(`QA_CHECK total=${total} pass=${total - failed} fail=${failed}`);
  return failed === 0;
}
