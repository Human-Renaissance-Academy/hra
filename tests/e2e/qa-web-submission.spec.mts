/**
 * 학생 과제 제출 화면을 PC·모바일 전체 브라우저에서 확인합니다(업로드 대상은 격리 private 저장소).
 * 서버 경계·멱등성·마감 검증은 G1 게이트가 담당하므로 화면 흐름만 확인합니다.
 * [UPLOAD]는 WebKit에서 실행하지 않습니다. Playwright WebKit은 File 요청 본문을 노출하지 않아
 * 로컬 저장소로 전달할 수 없으므로, WebKit의 실제 업로드는 미검증입니다.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createAcademicG1Assignment } from "../support/academic-g1-fixture.mjs";
import { routeAcademicBrowserNetwork } from "../support/academic-g1-network.mjs";
import { academicBlobHost } from "../support/qa/personas.mjs";
import {
  apiLogin,
  expect,
  expectNoOverflow,
  personas,
  qaIds,
  resetRateLimit,
  sql,
  test,
} from "../support/qa-web-test.mjs";
import { resourceQaPdfBytes } from "../support/resource-qa-pdf.mjs";

// 격리 저장소는 실행마다 만든 loopback 인증서를 씁니다.
test.use({ ignoreHTTPSErrors: true, serviceWorkers: "block" });

test.beforeEach(async () => {
  await resetRateLimit();
});

test("학생 과제 상세는 PDF가 아닌 파일을 거절하고 안내한다", async ({ page, isMobile }) => {
  await apiLogin(page, personas.studentA.email);
  await page.goto(`/member/assignments/${qaIds.active}`);
  await page.waitForLoadState("networkidle");
  await expectNoOverflow(page, "과제 상세");
  const submit = page.getByRole("button", { name: "최종 제출", exact: true });
  await page.getByLabel("제출할 PDF 파일", { exact: true }).setInputFiles({
    name: "합성.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("synthetic"),
  });
  await (isMobile ? submit.tap() : submit.press("Enter"));
  await expect(page.getByRole("status")).toContainText("PDF 파일 한 개");
});

test("[UPLOAD] 학생이 PDF를 최종 제출해 결과를 다시 확인한다", async ({
  page,
  context,
  baseURL,
  isMobile,
  browserName,
}) => {
  // QA 환경은 격리 PG 폴더(HRA_RESOURCE_QA_ROOT)에 저장소의 브라우저 주소를 남깁니다.
  const { browserStoreOrigin } = JSON.parse(
    readFileSync(join(process.env.HRA_RESOURCE_QA_ROOT!, "qa-context.json"), "utf8"),
  );
  const blocked: string[] = [];
  const app = new URL(baseURL!);
  await routeAcademicBrowserNetwork(context, {
    // 도우미는 숫자 루프백만 받습니다. 브라우저 요청의 localhost 주소는 아래 route가 먼저 처리합니다.
    appOrigin: `http://127.0.0.1:${app.port}`,
    browserStoreOrigin,
    blobHost: academicBlobHost,
    onBlocked: () => void blocked.push("BROWSER_EXTERNAL_ORIGIN"),
  });
  await context.route(`${app.origin}/**`, (route) => route.continue());
  // Firefox는 route.continue로 바꾼 저장소 주소를 CORS 오류로 거절해, 시험 프로세스가 대신 전달합니다.
  if (browserName === "firefox") {
    await context.route(
      (url) =>
        url.hostname === academicBlobHost ||
        (url.origin === "https://vercel.com" && url.pathname.startsWith("/api/blob")),
      async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        const headers: Record<string, string> = {
          ...(await request.allHeaders()),
          "x-hra-test-blob-origin": url.origin,
        };
        delete headers.host;
        const response = await route.fetch({
          url: `${browserStoreOrigin}${url.pathname}${url.search}`,
          headers,
          maxRedirects: 0,
        });
        await route.fulfill({ response });
      },
    );
  }
  const assignment = await createAcademicG1Assignment(sql, { dueSeconds: 3600 });

  await apiLogin(page, personas.studentA.email);
  await page.goto("/resources");
  const next = page.locator(`main a[href="/member/assignments/${assignment}"]`);
  await expect(next).toContainText("G1 격리 추가 과제");
  await expectNoOverflow(page, "학사포털 미제출 과제");
  await (isMobile ? next.tap() : next.click());
  await expect(page).toHaveURL(new RegExp(`/member/assignments/${assignment}$`));
  await page.waitForLoadState("networkidle");
  await expectNoOverflow(page, "과제 상세");
  const file = page.getByLabel("제출할 PDF 파일", { exact: true });
  const submit = page.getByRole("button", { name: "최종 제출", exact: true });
  const press = () => (isMobile ? submit.tap() : submit.press("Enter"));

  await file.setInputFiles({
    name: "합성 제출.pdf",
    mimeType: "application/pdf",
    buffer: resourceQaPdfBytes(),
  });
  await press();
  const done = page.getByRole("region", { name: "최종 제출 결과" });
  await expect(done).toBeVisible({ timeout: 30_000 });
  await expectNoOverflow(page, "제출 완료");
  await page.reload();
  await expect(done.getByRole("link", { name: "합성 제출.pdf 다운로드" })).toBeVisible();
  await expect(file).toHaveCount(0);
  expect(
    await sql(
      `SELECT count(*) FROM assignment_submissions s
       JOIN assignment_targets t ON t.id=s.assignment_target_id WHERE t.assignment_id=$1::uuid`,
      [assignment],
    ),
  ).toBe("1");
  await page.goto("/resources");
  await expect(page.getByRole("link", { name: "내 과제·제출 확인" })).toBeVisible();
  await expect(next).toHaveCount(0);
  const history = page.getByRole("link", { name: "내 과제·제출 확인" });
  await (isMobile ? history.tap() : history.click());
  await expect(
    page
      .getByRole("listitem")
      .filter({ has: page.locator(`a[href="/member/assignments/${assignment}"]`) }),
  ).toContainText("제출 완료");
  expect(blocked, "앱·격리 저장소 밖 요청").toEqual([]);
});
