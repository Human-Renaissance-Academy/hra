/**
 * QA 웹 브라우저 여정(qa-web-*.spec.ts)의 공용 도우미입니다.
 * - 앱 origin 밖의 브라우저 요청을 모두 차단하고, 차단한 요청이 있으면 시험을 실패시킵니다.
 * - 화면에서 처리되지 않은 JavaScript 오류가 나면 실패시킵니다.
 * - 합성 계정 로그인과 격리 DB SQL만 제공합니다(tests/support/qa 환경 전용).
 */
import { randomUUID } from "node:crypto";
import { expect, test as base, type BrowserContext, type Page } from "@playwright/test";
import { academicG1Sql } from "./academic-g1-fixture.mjs";
import { personaPassword, personas, qaIds } from "./qa/personas.mjs";

export { expect, personaPassword, personas, qaIds };

/** 시험이 직접 만든 context에도 같은 차단 규칙을 적용할 수 있게 guard(context)를 제공합니다. */
export const test = base.extend<{ guard: (context: BrowserContext) => Promise<void> }>({
  guard: [
    async ({ context, baseURL }, use) => {
      const origin = new URL(baseURL!).origin;
      const blocked: string[] = [];
      const errors: string[] = [];
      // WebKit은 화면 이동으로 취소된 선행 요청(RSC prefetch)을 아래 문구의 오류로 알립니다.
      const cancelledPrefetch = /[?&]_rsc=\S* due to access control checks\.$/;
      const guard = async (target: BrowserContext) => {
        await target.route("**/*", (route) => {
          const url = new URL(route.request().url());
          if (url.origin === origin || url.protocol === "data:" || url.protocol === "blob:") {
            return route.continue();
          }
          blocked.push(url.origin);
          return route.abort("blockedbyclient");
        });
        await target.routeWebSocket(/.*/, async (socket) => {
          blocked.push(new URL(socket.url()).origin);
          await socket.close();
        });
        target.on("page", (page) =>
          page.on("pageerror", (error) => {
            if (!cancelledPrefetch.test(error.message)) errors.push(error.message);
          }),
        );
      };
      await guard(context);
      await use(guard);
      expect([...new Set(blocked)], "앱 밖 origin 요청").toEqual([]);
      expect(errors, "처리되지 않은 화면 오류").toEqual([]);
    },
    { auto: true },
  ],
});

/** 격리 클러스터에서만 동작하는 SQL입니다. 첫 행의 첫 값을 돌려줍니다. */
export const sql = (query: string, params: unknown[] = []) =>
  academicG1Sql(process.env)(query, params) as Promise<string | null>;

/** 반복 로그인이 요청 제한에 걸리지 않게 시험마다 비웁니다. */
export const resetRateLimit = () => sql("TRUNCATE rate_limit_events");

/** 시험이 값을 바꾸는 계정은 공유 persona 대신 새 합성 계정을 씁니다. */
export async function createUser(role: "PENDING" | "MEMBER" | "FACULTY", cohort?: string) {
  const id = randomUUID();
  const email = `web-${id.slice(0, 8)}@qa.invalid`;
  const name = `웹QA ${id.slice(0, 8)}`;
  await sql(
    `INSERT INTO users(id,name,email,password_hash,role,cohort_id)
     SELECT $1::uuid,$2,$3,password_hash,$4,$5::uuid FROM users WHERE id=$6::uuid`,
    [id, name, email, role, cohort ?? null, personas.studentA.id],
  );
  return { id, email, name };
}

/** 화면이 준비(hydration)되기 전의 입력은 버려질 수 있어 값이 유지될 때까지 채웁니다. */
export async function fillWhenReady(page: Page, label: string, value: string) {
  const input = page.getByLabel(label, { exact: true });
  await expect(async () => {
    await input.fill(value);
    await expect(input).toHaveValue(value, { timeout: 100 });
  }).toPass();
}

/** 실제 credentials 로그인 화면(/admin/login)을 사용합니다. 비관리자는 callbackUrl로 이동합니다. */
export async function uiLogin(page: Page, email: string, callbackUrl = "/admin") {
  await page.goto(`/admin/login?callbackUrl=${encodeURIComponent(callbackUrl)}`);
  await page.waitForLoadState("networkidle");
  await fillWhenReady(page, "이메일", email);
  await fillWhenReady(page, "비밀번호", personaPassword);
  await page.getByRole("button", { name: "로그인", exact: true }).click();
  await page.waitForURL((url) => url.pathname === new URL(callbackUrl, url).pathname);
}

/** 화면 조작이 시험 대상이 아닐 때 같은 credentials API로 세션만 만듭니다. */
export async function apiLogin(page: Page, email: string) {
  const origin = new URL(test.info().project.use.baseURL!).origin;
  const { csrfToken } = await (await page.request.get("/api/auth/csrf")).json();
  await page.request.post("/api/auth/callback/credentials", {
    form: { csrfToken, email, password: personaPassword, callbackUrl: origin },
    headers: { Origin: origin, "X-Auth-Return-Redirect": "1" },
    maxRedirects: 0,
  });
  const session = await (await page.request.get("/api/auth/session")).json();
  expect(session?.user, "로그인 세션").toBeTruthy();
}

/** 비로그인은 로그인 화면으로, 로그인한 권한 부족 계정은 403으로 막히는지 확인합니다. */
export async function expectAdminDenied(page: Page, path: string, signedIn: boolean) {
  const response = await page.goto(path);
  if (signedIn) {
    expect(response?.status(), path).toBe(403);
    await expect(page.locator("body")).toHaveText("관리자만 접근할 수 있습니다.");
  } else {
    await expect(page, path).toHaveURL(/\/login/);
  }
}

/**
 * 한국시간 "오늘"의 합성 수업을 만듭니다. 일정 날짜는 한국 시계 값을 그대로 저장하므로
 * fixture의 now()(UTC) 일정은 00~09시(KST)에 전날이 됩니다. 반환한 함수로 지웁니다.
 */
export async function createTodayLesson() {
  const title = `웹QA 수업 ${randomUUID().slice(0, 8)}`;
  const id = randomUUID();
  await sql(
    `INSERT INTO schedule_events(id,cohort_id,title,event_date,event_type)
     VALUES($1::uuid,$2::uuid,$3,date_trunc('day',now() AT TIME ZONE 'Asia/Seoul')+interval '10 hours','CLASS')`,
    [id, qaIds.cohortA, title],
  );
  return { title, remove: () => sql("DELETE FROM schedule_events WHERE id=$1::uuid", [id]) };
}

/** 가로 넘침이 없는지 확인합니다. */
export async function expectNoOverflow(page: Page, label: string) {
  // 실패 원인을 알 수 있게 화면 밖으로 나간 요소를 함께 반환합니다. 스크롤 영역 안의 요소는 제외합니다.
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const root = document.documentElement;
          if (root.scrollWidth <= root.clientWidth) return [];
          const clipped = (element: Element) => {
            for (let parent = element.parentElement; parent; parent = parent.parentElement) {
              if (parent !== document.body && getComputedStyle(parent).overflowX !== "visible")
                return true;
            }
            return false;
          };
          const offenders = [...document.querySelectorAll("body *")]
            .filter((e) => e.getBoundingClientRect().right > root.clientWidth && !clipped(e))
            .map((e) => e.outerHTML.slice(0, 120));
          return [`${root.scrollWidth - root.clientWidth}px`, ...offenders.slice(-3)];
        }),
      { message: `${label} 가로 넘침` },
    )
    .toEqual([]);
}

/** 보이는 조작 요소·이미지 가운데 접근 가능한 이름(또는 alt 속성)이 없는 것을 반환합니다. */
export function unnamedElements(page: Page) {
  return page.evaluate(() => {
    const visible = (element: Element) => {
      const box = element.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && getComputedStyle(element).visibility !== "hidden";
    };
    const named = (element: Element): boolean => {
      const input = element as HTMLInputElement;
      return Boolean(
        element.getAttribute("aria-label")?.trim() ||
        element.getAttribute("aria-labelledby") ||
        element.getAttribute("title")?.trim() ||
        element.getAttribute("placeholder")?.trim() ||
        input.labels?.length ||
        (element.tagName !== "INPUT" &&
          element.tagName !== "SELECT" &&
          element.tagName !== "TEXTAREA" &&
          (element.textContent?.trim() || element.querySelector("img[alt]:not([alt=''])"))),
      );
    };
    const controls = [
      ...document.querySelectorAll("a[href],button,select,textarea,input:not([type=hidden])"),
    ].filter((element) => visible(element) && !element.closest("[aria-hidden=true]"));
    return [
      ...controls.filter((element) => !named(element)),
      ...[...document.querySelectorAll("img:not([alt])")].filter(visible),
    ].map((element) => element.outerHTML.slice(0, 120));
  });
}

/**
 * WCAG 2.2 AA 2.5.8(최소 24px)을 어기는 버튼·입력. 24px보다 작아도 중심의 24px 원이 다른 조작과
 * 겹치지 않으면 간격 예외로 통과합니다. 문장 속 링크는 검사하지 않습니다.
 */
export function tinyTargets(page: Page) {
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
          // 화면에서 숨긴(sr-only) 파일 입력은 옆의 버튼이 터치 대상입니다.
          !element.closest("[aria-hidden=true],[contenteditable],.sr-only"),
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
