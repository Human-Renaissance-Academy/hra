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
