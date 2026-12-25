/**
 * 모바일 웹 터치 여정(Chromium·WebKit 기기 에뮬레이션). 실기기·iOS Safari 검증이 아닙니다.
 * 자료실 목록·필터의 폭별 회귀는 기존 resources-responsive spec(#601)이 담당하므로 반복하지 않습니다.
 */
import type { Locator, Page } from "@playwright/test";
import {
  apiLogin,
  createTodayLesson,
  createUser,
  expect,
  expectNoOverflow,
  fillWhenReady,
  personaPassword,
  personas,
  qaIds,
  resetRateLimit,
  test,
  unnamedElements,
} from "../support/qa-web-test.mjs";

const widths = [320, 375, 390, 430, 768] as const;
const height = (width: number) => (width === 768 ? 1024 : 800);

test.beforeEach(async () => {
  await resetRateLimit();
});

/**
 * WCAG 2.2 AA 2.5.8(최소 24px)을 어기는 버튼·입력. 24px보다 작아도 중심의 24px 원이 다른 조작과
 * 겹치지 않으면 간격 예외로 통과합니다. 문장 속 링크는 검사하지 않습니다.
 */
function tinyTargets(page: Page) {
  return page.evaluate(() => {
    const all = [
      ...document.querySelectorAll("main a, main button, main input, header button, header a"),
    ]
      .map((element) => ({ element, box: element.getBoundingClientRect() }))
      .filter(
        ({ element, box }) =>
          box.width > 0 &&
          box.height > 0 &&
          getComputedStyle(element).visibility !== "hidden" &&
          !element.closest("[aria-hidden=true],[contenteditable]"),
      );
    return all
      .filter(({ element, box }) => {
        const inSentence =
          element.tagName === "A" &&
          getComputedStyle(element).display === "inline" &&
          [...element.parentElement!.childNodes].some(
            (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
          );
        if (inSentence || (element as HTMLInputElement).type === "checkbox") return false;
        if (box.width >= 24 && box.height >= 24) return false;
        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        return all.some((other) => {
          if (other.element === element) return false;
          if (element.contains(other.element) || other.element.contains(element)) return false;
          const dx = Math.max(other.box.left - x, 0, x - other.box.right);
          const dy = Math.max(other.box.top - y, 0, y - other.box.bottom);
          return Math.hypot(dx, dy) < 12;
        });
      })
      .map(({ element }) => element.outerHTML.slice(0, 100));
  });
}

async function tapUntil(target: Locator, done: () => Promise<unknown>) {
  // hydration 전에 누른 입력은 버려질 수 있어 결과가 보일 때까지 다시 누릅니다.
  await expect(async () => {
    await target.tap();
    await done();
  }).toPass();
}

for (const width of widths) {
  test.describe(`${width}px`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height: height(width) });
    });

    test("공개 화면은 넘침·이름 없는 조작·작은 터치 대상 없이 보인다", async ({ page }) => {
      for (const [path, text] of [
        ["/", "수료생 이야기"],
        ["/notices", "경로 시험 공지"],
        [`/notices/${qaIds.content.notice}`, "시험 공지 본문"],
        ["/faq", "시험 질문"],
        ["/recruitment", "합성 모집 안내"],
        ["/faculty", "경로 시험 교수"],
        ["/login", "소셜 로그인"],
        ["/admin/login", "관리자 로그인"],
      ]) {
        const response = await page.goto(path);
        expect(response?.status(), path).toBe(200);
        await expect(page.locator("body"), path).toContainText(text);
        await expectNoOverflow(page, path);
        expect(await unnamedElements(page), path).toEqual([]);
        expect(await tinyTargets(page), path).toEqual([]);
      }
    });

    test("홈 수료생 이야기 링크는 슬라이드 점에 가려지지 않고 터치로 열린다", async ({ page }) => {
      await page.goto("/");
      await page.locator("main").getByRole("link", { name: "자세히 읽어보기" }).first().tap();
      await expect(page).toHaveURL(new RegExp(`/alumni/${qaIds.content.alumni}$`));
    });

    test("터치로 메뉴를 열어 공지 화면으로 이동하고 스크롤 잠금을 푼다", async ({ page }) => {
      await page.goto("/");
      if (width < 768) {
        const toggle = page.getByRole("button", { name: "메뉴 열기/닫기" });
        await tapUntil(toggle, () =>
          expect(toggle).toHaveAttribute("aria-expanded", "true", { timeout: 500 }),
        );
        await page.getByRole("button", { name: "소식" }).tap();
        await page.locator("header").getByRole("link", { name: "공지사항" }).tap();
        await expect(toggle).toHaveAttribute("aria-expanded", "false");
      } else {
        const news = page.locator("header").getByRole("button", { name: "소식" });
        await tapUntil(news, () =>
          expect(news).toHaveAttribute("aria-expanded", "true", { timeout: 500 }),
        );
        await page.locator("header").getByRole("link", { name: "공지사항" }).tap();
      }
      await expect(page).toHaveURL(/\/notices$/);
      await expect(page.getByRole("heading", { name: "공지사항", level: 1 })).toBeVisible();
      expect(await page.evaluate(() => document.body.style.overflow)).not.toBe("hidden");
    });

    test("회원이 터치로 로그인해 마이페이지·과제·달력을 보고 로그아웃한다", async ({ page }) => {
      const user = await createUser("MEMBER", qaIds.cohortA);
      await page.goto("/admin/login?callbackUrl=%2Fmypage");
      await page.waitForLoadState("networkidle");
      await fillWhenReady(page, "이메일", user.email);
      await fillWhenReady(page, "비밀번호", "wrong-password-for-qa");
      await page.getByRole("button", { name: "로그인", exact: true }).tap();
      await expect(page.getByText("이메일 또는 비밀번호가 올바르지 않습니다")).toBeInViewport();
      await fillWhenReady(page, "비밀번호", personaPassword);
      await page.getByRole("button", { name: "로그인", exact: true }).tap();
      await page.waitForURL(/\/mypage$/);
      await expect(page.getByRole("heading", { name: "마이페이지" })).toBeVisible();
      await expectNoOverflow(page, "마이페이지");

      await page.goto("/member/assignments");
      await expect(page.locator("main")).toContainText("내 과제");
      await expectNoOverflow(page, "내 과제");

      const today = await createTodayLesson();
      await page.goto("/");
      const next = page.getByRole("button", { name: "다음 달 보기" });
      const lesson = page.locator("main").getByText(today.title);
      await expect(lesson).toBeVisible();
      await tapUntil(next, () => expect(lesson).toBeHidden({ timeout: 2_000 }));
      await page.getByRole("button", { name: "오늘", exact: true }).tap();
      await expect(lesson).toBeVisible();
      await expectNoOverflow(page, "달력");
      await today.remove();

      await page.goto("/mypage");
      await page.waitForLoadState("networkidle");
      await page.getByRole("main").getByRole("button", { name: "로그아웃" }).tap();
      await page.waitForURL((url) => url.pathname === "/");
      await page.goto("/mypage");
      await expect(page).toHaveURL(/\/login/);
    });

    test("회원이 터치로 자료를 열고 PDF를 내려받는다", async ({ page }) => {
      await apiLogin(page, personas.studentA.email);
      await page.goto("/resources?category=강의 자료");
      // 768px 미만은 카드 목록, 그 이상은 표를 사용합니다.
      const list = page.getByTestId(
        width < 768 ? "mobile-resource-list" : "desktop-resource-table",
      );
      await list.getByRole("link", { name: "경로 시험 강의자료", exact: true }).tap();
      await expect(page).toHaveURL(new RegExp(`/class-materials/${qaIds.content.material}$`));
      await expectNoOverflow(page, "자료 상세");
      const button = page.getByRole("button", { name: "다운로드", exact: true });
      await expect(button).toBeInViewport();
      const downloading = page.waitForEvent("download");
      await button.tap();
      expect((await downloading).suggestedFilename()).toBe("시험.pdf");
    });

    test("교수·관리자의 작은 화면에서 입력·표·대화상자를 사용할 수 있다", async ({ page }) => {
      await apiLogin(page, personas.faculty.email);
      await page.goto("/resources/class-materials");
      await expectNoOverflow(page, "강의자료 등록");
      expect(await tinyTargets(page), "강의자료 등록").toEqual([]);

      // 계정을 바꾸기 전에 화면을 비웁니다.
      await page.goto("about:blank");
      await page.context().clearCookies();
      await apiLogin(page, personas.admin.email);
      for (const path of [
        "/admin",
        "/admin/users",
        "/admin/notices",
        "/admin/notices/new",
        "/admin/resources",
      ]) {
        await page.goto(path);
        await expectNoOverflow(page, path);
        expect(await unnamedElements(page), path).toEqual([]);
      }

      await page.goto("/admin/notices");
      const remove = page.getByRole("button", { name: "삭제" }).first();
      const dialog = page.getByRole("dialog");
      await remove.scrollIntoViewIfNeeded();
      await tapUntil(remove, () => expect(dialog).toBeVisible({ timeout: 1_000 }));
      const box = (await dialog.boundingBox())!;
      expect(box.x, "대화상자 왼쪽").toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, "대화상자 오른쪽").toBeLessThanOrEqual(width);
      await dialog.getByRole("button", { name: "취소" }).tap();
      await expect(dialog).toBeHidden();

      if (width < 768) {
        const menu = page.getByRole("button", { name: "메뉴 열기" });
        await tapUntil(menu, () => expect(dialog).toBeVisible({ timeout: 1_000 }));
        await expect(dialog).toContainText("HRA 관리자");
        await page.keyboard.press("Escape");
        await expect(dialog).toBeHidden();
        await expect(menu).toBeFocused();
        await menu.tap();
        await dialog.getByRole("link", { name: "회원 관리" }).tap();
        await expect(page).toHaveURL(/\/admin\/users$/);
        await expect(dialog, "이동 후 메뉴 닫힘").toBeHidden();
      }
    });
  });
}

test.describe("가로 방향", () => {
  test.use({ viewport: { width: 667, height: 375 } });

  test("낮은 화면에서도 공개 메뉴와 관리자 메뉴의 마지막 항목까지 갈 수 있다", async ({ page }) => {
    await page.goto("/");
    const toggle = page.getByRole("button", { name: "메뉴 열기/닫기" });
    await tapUntil(toggle, () =>
      expect(toggle).toHaveAttribute("aria-expanded", "true", { timeout: 500 }),
    );
    const login = page.locator("header").getByRole("link", { name: "로그인·회원가입" });
    await login.scrollIntoViewIfNeeded();
    await expect(login).toBeInViewport();
    await login.tap();
    await expect(page).toHaveURL(/\/login/);

    await apiLogin(page, personas.admin.email);
    await page.goto("/admin");
    await expectNoOverflow(page, "가로 관리자");
    const menu = page.getByRole("button", { name: "메뉴 열기" });
    const dialog = page.getByRole("dialog");
    await tapUntil(menu, () => expect(dialog).toBeVisible({ timeout: 1_000 }));
    const last = dialog.getByRole("link", { name: "회원 관리" });
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
    await last.tap();
    await expect(page).toHaveURL(/\/admin\/users$/);
  });
});
