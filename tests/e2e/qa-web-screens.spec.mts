/**
 * 정적 화면 전체의 넘침·접근 가능한 이름·터치 크기와 오류·빈 상태를 훑습니다.
 * 데스크톱은 기본 크기, 모바일·태블릿 프로젝트는 320/375/390/414/768px를 확인합니다.
 */
import type { Page } from "@playwright/test";
import {
  apiLogin,
  createUser,
  expect,
  personas,
  qaIds,
  resetRateLimit,
  test,
  tinyTargets,
  unnamedElements,
} from "../support/qa-web-test.mjs";

const mobileWidths = [320, 375, 390, 414, 768];

// 이전·진입 경로는 정해진 화면으로 넘어갑니다. 그 밖의 화면은 요청한 경로에 머물러야 합니다.
const redirects: Record<string, string> = {
  "/admin/templates": "/admin/resources/templates",
  "/admin/templates/new": "/admin/resources/templates/new",
  "/member/templates": "/resources",
  "/register": "/login",
  "/admin/academics": "/admin/academics/students",
};

test.beforeEach(async () => {
  await resetRateLimit();
});

// 화면마다 networkidle을 기다리는 시간이 대부분이라 같은 세션의 탭 여러 개로 나눠 확인합니다.
const tabs = 4;

/** 화면마다 모든 폭을 확인하고 결함을 한 번에 모아 보고합니다. */
async function sweep(page: Page, paths: string[], mobile: boolean) {
  const problems: string[] = [];
  const queue = [...paths];
  const inspect = async (tab: Page) => {
    for (let path = queue.shift(); path; path = queue.shift()) {
      const response = await tab.goto(path);
      if (response?.status() !== 200) problems.push(`${path}: HTTP ${response?.status()}`);
      await tab.waitForLoadState("networkidle");
      const arrived = new URL(tab.url()).pathname;
      if (arrived !== (redirects[path] ?? path)) problems.push(`${path}: 도착 경로 ${arrived}`);
      for (const width of mobile ? mobileWidths : [tab.viewportSize()!.width]) {
        if (mobile) await tab.setViewportSize({ width, height: width === 768 ? 1024 : 800 });
        const overflow = await tab.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        if (overflow > 0) problems.push(`${path} ${width}px: 가로 넘침 ${overflow}px`);
        for (const element of await unnamedElements(tab))
          problems.push(`${path} ${width}px: 이름 없음 ${element}`);
        if (mobile)
          for (const element of await tinyTargets(tab))
            problems.push(`${path} ${width}px: 작은 대상 ${element}`);
      }
    }
  };
  const others = await Promise.all(
    Array.from({ length: Math.min(tabs, paths.length) - 1 }, () => page.context().newPage()),
  );
  await Promise.all([page, ...others].map(inspect));
  await Promise.all(others.map((tab) => tab.close()));
  expect(problems.sort()).toEqual([]);
}

test("나머지 공개 화면", async ({ page, isMobile }) => {
  await sweep(
    page,
    [
      "/about",
      "/curriculum",
      "/cohorts",
      "/press",
      "/gallery",
      "/alumni",
      "/register",
      "/recruitment/apply",
    ],
    isMobile,
  );
});

for (const persona of ["studentA", "faculty"] as const) {
  test(`${persona}: 회원·자료 화면`, async ({ page, isMobile }) => {
    await apiLogin(page, personas[persona].email);
    await sweep(
      page,
      [
        "/mypage",
        "/resources",
        "/resources/class-logs",
        "/resources/weekly-texts",
        "/member/templates",
        ...(persona === "faculty" ? ["/resources/class-materials"] : []),
        ...(persona === "studentA"
          ? ["/member/assignments", `/member/assignments/${qaIds.active}`]
          : []),
      ],
      isMobile,
    );
  });
}

test("관리자 정적 화면", async ({ page, isMobile }) => {
  test.setTimeout(180_000);
  await apiLogin(page, personas.admin.email);
  const sections = [
    "alumni",
    "application-forms",
    "faculty",
    "faq",
    "gallery",
    "notices",
    "press",
    "recruitment",
    "resources",
    "resources/class-materials",
    "resources/guidebooks",
    "resources/templates",
    "resources/weekly-texts",
    "schedule",
    "templates",
  ];
  await sweep(
    page,
    [
      "/admin",
      "/admin/users",
      "/admin/docs",
      "/admin/recruitment-settings",
      ...sections.flatMap((name) => [`/admin/${name}`, `/admin/${name}/new`]),
    ],
    isMobile,
  );
});

test("학사 운영 담당자 화면", async ({ page, isMobile }) => {
  await apiLogin(page, personas.manager.email);
  await sweep(
    page,
    [
      "/admin/academics",
      "/admin/academics/assignments",
      "/admin/academics/assignments/new",
      `/admin/academics/assignments/${qaIds.active}`,
      `/admin/academics/assignments/${qaIds.active}/submissions`,
      "/admin/academics/students",
      "/admin/academics/students/new",
    ],
    isMobile,
  );
});

test("없는 주소·승인 대기·학적 없는 회원의 안내 화면", async ({ page }) => {
  const missing = await page.goto("/없는-화면");
  expect(missing?.status()).toBe(404);
  await expect(page.locator("body")).toContainText(/찾을 수 없|존재하지 않/);

  const member = await createUser("MEMBER");
  await apiLogin(page, member.email);
  await page.goto("/member/assignments");
  await expect(page.locator("main")).toContainText("유효한 학생 학적이 없습니다");

  // 열린 화면의 늦은 요청이 이전 세션 쿠키를 다시 쓰지 않게 먼저 비웁니다.
  await page.goto("about:blank");
  await page.context().clearCookies();
  const pending = await createUser("PENDING");
  await apiLogin(page, pending.email);
  await page.goto("/resources");
  await expect(page).toHaveURL(/\/pending$/);
  await expect(page.locator("main")).toContainText("승인");
});
