/**
 * 공동 자료 API v1의 Web 쿠키와 모바일 Bearer 권한 일치를 실제 HTTP로 확인합니다.
 *
 * - production 빌드(`next start`), 실제 스키마를 설치한 임시 PostgreSQL, 실습 환경의 합성 계정·자료·전송 어댑터를 재사용합니다.
 * - 기대값의 근거는 docs/resource-access-policy.md 입니다.
 * - 같은 로그인(쿠키·토큰)을 유지한 채 DB의 기수·역할·세션 버전을 바꿔 다음 요청에 반영되는지 확인합니다.
 * - 운영 자원·환경 파일을 읽지 않으며 토큰·쿠키·응답 원문을 출력하지 않습니다.
 *
 * 실행: 환경을 제거한 `npm run build` 뒤
 *   HRA_TEST_PG_BIN=<PostgreSQL bin> node --test tests/integration/qa-resource-transport-parity.test.mjs
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  childProcess,
  freePort,
  safeEnvironment,
  stopChild,
  waitForApp,
} from "../support/mobile-bearer-runtime.mjs";
import {
  installPracticeFixture,
  practiceAccounts,
  practiceBlobHost,
  practiceBlobToken,
  practicePassword,
} from "../support/practice-fixture.mjs";
import { exportQaSchemaSql } from "../support/qa-schema-export.mjs";
import { createQaPostgres } from "../support/resource-qa-postgres.mjs";

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
let cluster;
let app;
let origin;

// 실습 fixture의 고정 식별자 규칙과 같습니다(2: 기수, 3: 강의자료, 4: 주차별 텍스트).
const id = (group, number) => `7${group}000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const cohortA = id(2, 1);
const cohortB = id(2, 2);
const materialStudent = id(3, 1);
const materialFaculty = id(3, 2);
const weeklyA = id(4, 1);
const weeklyB = id(4, 2);
const classLogB = id(5, 1);
const missing = id(9, 9);
const unassigned = { id: id(1, 5), email: "unassigned@practice.invalid" };

const accounts = {
  pending: practiceAccounts.PENDING,
  member: practiceAccounts.MEMBER,
  unassigned,
  faculty: practiceAccounts.FACULTY,
  admin: practiceAccounts.ADMIN,
};
const base = "/api/v1/resources";

/** 정상 CSRF·credentials 왕복으로 Web 세션 쿠키를 만듭니다. */
async function webSession(account) {
  const csrfResponse = await fetch(`${origin}/api/auth/csrf`, { redirect: "manual" });
  const pairs = csrfResponse.headers.getSetCookie().map((value) => value.split(";", 1)[0]);
  const { csrfToken } = await csrfResponse.json();
  const response = await fetch(`${origin}/api/auth/callback/credentials`, {
    method: "POST",
    redirect: "manual",
    headers: {
      Origin: origin,
      Cookie: pairs.join("; "),
      "Content-Type": "application/x-www-form-urlencoded",
      "X-Auth-Return-Redirect": "1",
    },
    body: new URLSearchParams({
      csrfToken,
      email: account.email,
      password: practicePassword,
      callbackUrl: origin,
    }),
  });
  await response.body?.cancel();
  const cookie = [
    ...pairs,
    ...response.headers.getSetCookie().map((value) => value.split(";", 1)[0]),
  ].join("; ");
  assert.match(cookie, /session-token/, "Web 로그인 실패");
  return { Cookie: cookie };
}

async function mobileSession(account) {
  const response = await fetch(`${origin}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: account.email, password: practicePassword }),
  });
  assert.equal(response.status, 200, "모바일 로그인 실패");
  return { Authorization: `Bearer ${(await response.json()).session.accessToken}` };
}

const bothSessions = async (account) => ({
  cookie: await webSession(account),
  bearer: await mobileSession(account),
});

/** 상태 코드와, 비교에 필요한 최소 정보(식별자 목록 또는 오류 코드)만 돌려줍니다. */
async function call(path, headers = {}) {
  const response = await fetch(`${origin}${path}`, {
    headers,
    redirect: "manual",
    signal: AbortSignal.timeout(30_000),
  });
  const type = response.headers.get("content-type") ?? "";
  if (!type.includes("application/json")) {
    await response.arrayBuffer();
    return { status: response.status, location: response.headers.get("location") };
  }
  const body = await response.json();
  if (body.error)
    return { status: response.status, code: body.error.code, message: body.error.message };
  const list = body.weeklyTexts ?? body.classMaterials ?? body.classLogs;
  return { status: response.status, ...(list ? { ids: list.map((item) => item.id).sort() } : {}) };
}

/** 두 전송의 결과가 같음을 먼저 확인하고 그 공통 결과를 돌려줍니다. */
async function parity(sessions, path) {
  const cookie = await call(path, sessions.cookie);
  const bearer = await call(path, sessions.bearer);
  assert.deepEqual(bearer, cookie, `Cookie·Bearer 결과 불일치: ${path}`);
  return cookie;
}

async function expectStatuses(sessions, expected) {
  for (const [path, status] of Object.entries(expected)) {
    assert.equal((await parity(sessions, path)).status, status, path);
  }
}

before(async () => {
  assert.ok(process.env.HRA_TEST_PG_BIN, "HRA_TEST_PG_BIN이 필요합니다.");
  assert.ok(existsSync(join(root, ".next/BUILD_ID")), "먼저 npm run build를 실행하세요.");
  assert.ok(
    ![".env", ".env.local", ".env.production", ".env.production.local"].some((name) =>
      existsSync(join(root, name)),
    ),
    "환경 파일이 없는 체크아웃에서 실행해야 합니다.",
  );
  const schema = exportQaSchemaSql(root);
  cluster = createQaPostgres(process.env.HRA_TEST_PG_BIN);
  cluster.sql(schema);
  cluster.sql(readFileSync(join(root, "scripts/sql/rate-limit-reservations.sql"), "utf8"));
  installPracticeFixture(cluster);
  cluster.sql(`
    INSERT INTO users(id, name, email, password_hash, role)
      SELECT '${unassigned.id}', '실습 기수 미배정', '${unassigned.email}', password_hash, 'MEMBER'
      FROM users WHERE id = '${practiceAccounts.MEMBER.id}';
    INSERT INTO class_logs(id, title, content, class_date, cohort_id)
      VALUES ('${classLogB}', '합성 2기 수업일지', '합성 본문', now(), '${cohortB}');
  `);
  origin = `http://127.0.0.1:${await freePort()}`;
  app = childProcess(
    process.execPath,
    [
      join(root, "node_modules/next/dist/bin/next"),
      "start",
      "--hostname",
      "127.0.0.1",
      "--port",
      new URL(origin).port,
    ],
    {
      cwd: root,
      env: {
        ...safeEnvironment(),
        ...cluster.environment,
        LC_ALL: "C",
        NODE_ENV: "production",
        NEXT_TELEMETRY_DISABLED: "1",
        AUTH_SECRET: randomBytes(48).toString("hex"),
        AUTH_TRUST_HOST: "true",
        AUTH_URL: origin,
        NEXTAUTH_URL: origin,
        NEXT_PUBLIC_APP_URL: origin,
        AUTH_GOOGLE_ID: "",
        AUTH_GOOGLE_SECRET: "",
        AUTH_KAKAO_ID: "",
        AUTH_KAKAO_SECRET: "",
        BLOB_READ_WRITE_TOKEN: "",
        RESOURCE_PRIVATE_BLOB_ENABLED: "true",
        RESOURCE_PRIVATE_BLOB_HOST: practiceBlobHost,
        RESOURCE_PRIVATE_READ_WRITE_TOKEN: practiceBlobToken,
        NODE_OPTIONS: `--import=${JSON.stringify(join(root, "tests/support/practice-preload.mjs"))}`,
      },
    },
  );
  await waitForApp(origin, app);
});

after(async () => {
  try {
    await stopChild(app);
  } finally {
    cluster?.close();
  }
});

// 사례마다 계정 상태와 조회·로그인 예산을 되돌려 순서 의존을 없앱니다.
beforeEach(() => {
  cluster.sql(`
    TRUNCATE rate_limit_events;
    UPDATE users SET role = 'MEMBER', cohort_id = '${cohortA}' WHERE id = '${practiceAccounts.MEMBER.id}';
  `);
});

describe("공동 자료 API v1: Web 쿠키와 모바일 Bearer 권한 일치", () => {
  it("비로그인과 잘못된 Bearer는 401이며 유효한 쿠키로 대체되지 않습니다", async () => {
    const cookie = await webSession(accounts.member);
    for (const path of [
      `${base}/weekly-texts`,
      `${base}/class-materials`,
      `${base}/class-logs`,
      `${base}/guidebooks`,
      `${base}/weekly-texts/${weeklyA}/file`,
      `${base}/class-materials/${materialStudent}/file`,
    ]) {
      assert.equal((await call(path)).status, 401, path);
      assert.equal(
        (await call(path, { ...cookie, Authorization: "Bearer invalid" })).status,
        401,
        path,
      );
    }
  });

  it("승인 대기 계정은 목록·상세·파일이 모두 403입니다", async () => {
    await expectStatuses(await bothSessions(accounts.pending), {
      [`${base}/weekly-texts`]: 403,
      [`${base}/weekly-texts/${weeklyA}`]: 403,
      [`${base}/weekly-texts/${weeklyA}/file`]: 403,
      [`${base}/class-materials`]: 403,
      [`${base}/class-materials/${materialStudent}/file`]: 403,
      [`${base}/class-logs/${classLogB}`]: 403,
      [`${base}/guidebooks`]: 403,
    });
  });

  it("MEMBER는 본인 기수 텍스트와 학생 자료만 보며 직접 ID 접근은 없는 자료와 같은 404입니다", async () => {
    const sessions = await bothSessions(accounts.member);
    assert.deepEqual((await parity(sessions, `${base}/weekly-texts`)).ids, [weeklyA]);
    assert.deepEqual((await parity(sessions, `${base}/class-materials`)).ids, [materialStudent]);
    await expectStatuses(sessions, {
      [`${base}/weekly-texts/${weeklyA}`]: 200,
      [`${base}/weekly-texts/${weeklyA}/file`]: 200,
      [`${base}/class-materials/${materialStudent}/file`]: 200,
    });
    for (const [hidden, absent] of [
      [`${base}/weekly-texts/${weeklyB}`, `${base}/weekly-texts/${missing}`],
      [`${base}/weekly-texts/${weeklyB}/file`, `${base}/weekly-texts/${missing}/file`],
      [`${base}/class-materials/${materialFaculty}`, `${base}/class-materials/${missing}`],
      [
        `${base}/class-materials/${materialFaculty}/file`,
        `${base}/class-materials/${missing}/file`,
      ],
    ]) {
      const denied = await parity(sessions, hidden);
      assert.equal(denied.status, 404, hidden);
      assert.deepEqual(denied, await parity(sessions, absent), `존재 여부가 구분됩니다: ${hidden}`);
    }
  });

  it("기수 미배정 MEMBER는 주차별 텍스트를 보지 못합니다", async () => {
    const sessions = await bothSessions(accounts.unassigned);
    assert.deepEqual((await parity(sessions, `${base}/weekly-texts`)).ids, []);
    await expectStatuses(sessions, {
      [`${base}/weekly-texts/${weeklyA}`]: 404,
      [`${base}/weekly-texts/${weeklyA}/file`]: 404,
    });
  });

  it("수업일지 문서 API는 기능 플래그가 꺼져 있으면 승인 회원에게도 404입니다", async () => {
    for (const name of ["member", "unassigned", "faculty", "admin"]) {
      const sessions = await bothSessions(accounts[name]);
      await expectStatuses(sessions, {
        [`${base}/class-logs`]: 404,
        [`${base}/class-logs/${classLogB}`]: 404,
      });
    }
  });

  for (const name of ["faculty", "admin"]) {
    it(`${name.toUpperCase()}는 전체 기수 텍스트와 교수용 자료를 봅니다`, async () => {
      const sessions = await bothSessions(accounts[name]);
      assert.deepEqual((await parity(sessions, `${base}/weekly-texts`)).ids, [weeklyA, weeklyB]);
      assert.deepEqual((await parity(sessions, `${base}/class-materials`)).ids, [
        materialStudent,
        materialFaculty,
      ]);
      await expectStatuses(sessions, {
        [`${base}/weekly-texts/${weeklyB}/file`]: 200,
        [`${base}/class-materials/${materialFaculty}/file`]: 200,
      });
    });
  }

  it("기수를 옮기면 기존 로그인의 다음 요청부터 열람 범위가 바뀝니다", async () => {
    const sessions = await bothSessions(accounts.member);
    assert.equal((await parity(sessions, `${base}/weekly-texts/${weeklyA}/file`)).status, 200);
    cluster.sql(
      `UPDATE users SET cohort_id = '${cohortB}' WHERE id = '${practiceAccounts.MEMBER.id}';`,
    );
    await expectStatuses(sessions, {
      [`${base}/weekly-texts/${weeklyA}`]: 404,
      [`${base}/weekly-texts/${weeklyA}/file`]: 404,
      [`${base}/weekly-texts/${weeklyB}/file`]: 200,
    });
    cluster.sql(`UPDATE users SET cohort_id = NULL WHERE id = '${practiceAccounts.MEMBER.id}';`);
    assert.deepEqual((await parity(sessions, `${base}/weekly-texts`)).ids, []);
  });

  it("역할을 승인 대기로 낮추면 기존 로그인의 다음 요청부터 403입니다", async () => {
    const sessions = await bothSessions(accounts.member);
    assert.equal((await parity(sessions, `${base}/guidebooks`)).status, 200);
    cluster.sql(`UPDATE users SET role = 'PENDING' WHERE id = '${practiceAccounts.MEMBER.id}';`);
    await expectStatuses(sessions, {
      [`${base}/guidebooks`]: 403,
      [`${base}/weekly-texts/${weeklyA}/file`]: 403,
      [`${base}/class-materials/${materialStudent}/file`]: 403,
    });
  });

  it("세션 버전이 오르면 쿠키와 Bearer 모두 401입니다", async () => {
    const sessions = await bothSessions(accounts.member);
    cluster.sql(
      `UPDATE users SET session_version = session_version + 1 WHERE id = '${practiceAccounts.MEMBER.id}';`,
    );
    await expectStatuses(sessions, {
      "/api/v1/me": 401,
      [`${base}/guidebooks`]: 401,
      [`${base}/weekly-texts/${weeklyA}/file`]: 401,
    });
  });

  it("Web 다운로드 경로는 Bearer를 인증 수단으로 받지 않습니다", async () => {
    const { bearer } = await bothSessions(accounts.faculty);
    const result = await call(`/api/resources/class-materials/${materialFaculty}/download`, bearer);
    assert.equal(result.status, 307);
    assert.equal(new URL(result.location, origin).pathname, "/login");
  });
});
