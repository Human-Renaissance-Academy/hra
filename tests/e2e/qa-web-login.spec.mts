/**
 * 격리 QA 서버의 일반 회원 로그인 화면(`/__qa/login`)이 실제 credentials·세션·요청 제한 경로를 쓰는지
 * 확인합니다. PC와 터치 기기 에뮬레이션에서 함께 실행합니다.
 */
import type { Page } from "@playwright/test";
import {
  expect,
  fillWhenReady,
  personaPassword,
  personas,
  qaIds,
  resetRateLimit,
  sql,
  test,
} from "../support/qa-web-test.mjs";

/** QA 로그인 화면에서 직접 입력해 로그인을 시도합니다. */
async function submit(page: Page, email: string, password: string, callbackUrl = "/mypage") {
  await page.goto(`/__qa/login?callbackUrl=${encodeURIComponent(callbackUrl)}`);
  await expect(page.getByRole("button", { name: "로그인", exact: true })).toBeEnabled();
  await fillWhenReady(page, "이메일", email);
  await fillWhenReady(page, "비밀번호", password);
  await page.getByRole("button", { name: "로그인", exact: true }).click();
}

const session = async (page: Page) => (await page.request.get("/api/auth/session")).json();

test.beforeEach(async () => {
  await resetRateLimit();
});

test("일반 회원이 로그인해 회원 화면을 열고 로그아웃하면 다시 차단된다", async ({ page }) => {
  await submit(page, personas.studentA.email, personaPassword);
  await page.waitForURL((url) => url.pathname === "/mypage");
  expect((await session(page)).user.id).toBe(personas.studentA.id);

  await page.goto("/__qa/login");
  await page.getByRole("button", { name: "로그아웃", exact: true }).click();
  await expect(page.getByText("로그인하지 않았습니다.")).toBeVisible();
  await page.goto("/mypage");
  await expect(page).toHaveURL(/\/login\?/);
});

test("승인 대기 계정은 로그인해도 회원 화면을 열지 못한다", async ({ page }) => {
  await submit(page, personas.pending.email, personaPassword);
  await page.waitForURL((url) => url.pathname === "/pending");
});

// 역할별 화면 진입 기대값은 HTTP 점검(tests/support/qa/check.mjs)의 역할 행렬과 같은 경계를 화면으로 확인합니다.
// 숫자는 요청한 주소에서의 응답 상태, "pending"은 승인 대기 화면으로의 이동입니다.
const weekly20 = `/resources/weekly-texts/${qaIds.content.weekly}`;
const weekly21 = `/resources/weekly-texts/${qaIds.weeklyOtherCohort}`;
const facultyMaterial = `/resources/class-materials/${qaIds.materialFaculty}`;
const academics = "/admin/academics/assignments";
type Screen = [path: string, expected: number | "pending"];
const roleScreens: [name: keyof typeof personas, screens: Screen[]][] = [
  [
    "faculty",
    [
      ["/mypage", 200],
      ["/resources/class-materials", 200],
      [facultyMaterial, 200],
      [weekly21, 200],
      ["/admin", 403],
    ],
  ],
  [
    "manager",
    [
      ["/mypage", 200],
      [academics, 200],
      ["/admin/academics/students", 200],
      ["/admin", 403],
      ["/admin/users", 403],
    ],
  ],
  [
    "admin",
    [
      ["/admin", 200],
      ["/admin/users", 200],
      [facultyMaterial, 200],
      // 홈페이지 관리자에게는 학사 책임자 안내와 함께 403을 돌려줍니다.
      [academics, 403],
    ],
  ],
  [
    "studentB",
    [
      ["/mypage", 200],
      [`/member/assignments/${qaIds.other}`, 200],
      [`/member/assignments/${qaIds.active}`, 404],
      [weekly21, 200],
      [weekly20, 404],
      [facultyMaterial, 404],
      ["/admin", 403],
    ],
  ],
  [
    "unassigned",
    [
      ["/mypage", 200],
      ["/resources", 200],
      [weekly20, 404],
      [weekly21, 404],
      [`/member/assignments/${qaIds.active}`, 404],
      ["/admin", 403],
    ],
  ],
  [
    "pending",
    [
      ["/mypage", "pending"],
      ["/resources", "pending"],
      [weekly20, "pending"],
      ["/admin", 403],
    ],
  ],
];

for (const [name, screens] of roleScreens) {
  test(`${name}: QA 로그인 화면으로 로그인한 역할별 화면 진입`, async ({ page }) => {
    await submit(page, personas[name].email, personaPassword);
    await page.waitForURL((url) => url.pathname === (name === "pending" ? "/pending" : "/mypage"));
    expect((await session(page)).user.id).toBe(personas[name].id);
    const actual: string[] = [];
    for (const [path] of screens) {
      // 이전 화면의 늦은 요청이 다음 이동을 중단하지 않게 기다립니다.
      await page.waitForLoadState("networkidle");
      const response = await page.goto(path);
      const arrived = new URL(page.url()).pathname;
      actual.push(`${path} ${arrived === "/pending" ? "pending" : response?.status()}`);
      if (arrived !== "/pending") expect(arrived).toBe(path);
    }
    expect(actual).toEqual(screens.map(([path, expected]) => `${path} ${expected}`));
  });
}

test("틀린 비밀번호를 반복하면 올바른 비밀번호도 제한된다", async ({ page }) => {
  const failure = page.getByText("로그인하지 못했습니다.");
  for (let attempt = 0; attempt < 5; attempt++) {
    await submit(page, personas.studentA.email, "wrong-password");
    await expect(failure).toBeVisible();
  }
  await submit(page, personas.studentA.email, personaPassword);
  await expect(failure).toBeVisible();
  expect(await session(page)).toBeNull();
  expect(Number(await sql("SELECT count(*) FROM rate_limit_events"))).toBeGreaterThan(0);
});

test("외부 주소 복귀 요청은 무시한다", async ({ page }) => {
  await submit(page, personas.studentA.email, personaPassword, "https://example.invalid/x");
  await page.waitForURL((url) => url.pathname === "/");
});

test("이중 슬래시 경로로 외부에 나가지 않는다", async ({ page, baseURL }) => {
  await submit(page, personas.studentA.email, personaPassword, "/.//example.invalid/x");
  await page.waitForURL((url) => url.pathname.endsWith("/example.invalid/x"));
  expect(new URL(page.url()).origin).toBe(new URL(baseURL!).origin);
});

test("일반 로그인 화면에는 비밀번호 입력이 생기지 않는다", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByText("현재 소셜 로그인이 설정되어 있지 않습니다.")).toBeVisible();
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
});
