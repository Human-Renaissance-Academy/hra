/**
 * #164 과거 과제 아카이브의 PC·모바일 화면과 보호 다운로드를 격리 PostgreSQL·가짜 Google에서 확인합니다.
 * 서버 상태(플래그·계획 승인·원본 변경)는 실행 폴더의 제어 파일로만 바꿉니다.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { academicG1Ids, academicG1Sql } from "../support/academic-g1-fixture.mjs";
import { archiveFiles } from "../support/qa-archive-data.mjs";
import { startBrowserBoundary } from "../support/qa/browser-boundary.mjs";
import { webCookie } from "../support/qa/check.mjs";
import { personas } from "../support/qa/personas.mjs";

const origin = process.env.HRA_G1_APP_ORIGIN ?? "";
const screens = process.env.HRA_ARCHIVE_SCREENS;
const sql = academicG1Sql(process.env) as (query: string) => Promise<string>;
const title = "합성 고전 서평 — 아주 긴 과제명이 좁은 화면에서도 넘치지 않는지 확인하는 항목";
const studentA = `시험 학생 가 (20기) · 식별자 끝 ${academicG1Ids.studentA.slice(-8)}`;
const unlinked = `시험 미연결 학생 (20기) · 식별자 끝 ${academicG1Ids.unlinked.slice(-8)}`;
const BASE = "/admin/academics/archive";
const viewports = { pc: { width: 1280, height: 900 }, mobile: { width: 375, height: 812 } };

const state: Record<string, unknown> = {};
async function control(patch: Record<string, unknown>) {
  Object.assign(state, patch);
  writeFileSync(
    join(process.env.HRA_RESOURCE_QA_ROOT!, "archive-control.json"),
    JSON.stringify(state),
  );
  // preload는 100ms마다 제어 파일을 읽습니다.
  await new Promise((done) => setTimeout(done, 500));
}

let boundary: Awaited<ReturnType<typeof startBrowserBoundary>>;
let context: BrowserContext;
let page: Page;
const received: string[] = [];
const cookies: Record<string, string> = {};

async function cookie(name: keyof typeof personas) {
  await sql("DELETE FROM rate_limit_events");
  return (cookies[name] ??= await webCookie(origin, name));
}
const get = async (path: string, name?: keyof typeof personas) =>
  fetch(`${origin}${path}`, {
    redirect: "manual",
    headers: name ? { Cookie: await cookie(name) } : {},
  });
const count = () =>
  sql(`SELECT (SELECT count(*) FROM academic_archive_items) || '/' ||
    (SELECT count(*) FROM academic_archive_links)`);
const itemId = (name: string, version = "FINAL") =>
  sql(`SELECT id::text FROM academic_archive_items WHERE assignment_title LIKE '${name}%'
    AND version_status='${version}' AND source_status='PRESENT'`);

/** 화면에 가로 넘침이 없는지 확인하고, 요청하면 합성 데이터 화면을 저장합니다. */
async function shot(name: string, target: Page = page) {
  for (const [kind, size] of Object.entries(viewports)) {
    await target.setViewportSize(size);
    const overflow = await target.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow, `${name} ${kind} 가로 넘침`).toBeLessThanOrEqual(0);
    if (screens)
      await target.screenshot({ path: join(screens, `${name}-${kind}.png`), fullPage: true });
  }
  await target.setViewportSize(viewports.pc);
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }) => {
  await control({ enabled: false });
  boundary = await startBrowserBoundary([origin]);
  context = await browser.newContext({
    ...boundary.contextOptions,
    viewport: viewports.pc,
    acceptDownloads: true,
  });
  await context.addCookies(
    (await cookie("manager")).split("; ").map((pair) => ({
      name: pair.slice(0, pair.indexOf("=")),
      value: pair.slice(pair.indexOf("=") + 1),
      url: origin,
    })),
  );
  page = await context.newPage();
  // 클라이언트가 받는 모든 앱 응답 본문(HTML·RSC·Action)을 모아 원본 식별자 노출을 검사합니다.
  page.on("response", (response) => {
    if (!response.url().startsWith(origin) || response.url().includes("/_next/")) return;
    void response.text().then(
      (body) => received.push(body),
      () => undefined,
    );
  });
});

test.afterAll(async () => {
  await context?.close();
  await boundary?.close();
});

test("플래그가 꺼지면 메뉴가 없고 화면·다운로드가 404다", async () => {
  await page.goto(`${origin}/admin/academics/students`);
  await expect(page.getByRole("link", { name: "학생 명부" })).toBeVisible();
  await expect(page.getByRole("link", { name: "과거 과제 아카이브" })).toHaveCount(0);
  for (const path of [BASE, `${BASE}/sync`]) {
    await page.goto(`${origin}${path}`);
    await expect(page.getByText("요청하신 페이지를 찾을 수 없습니다.")).toBeVisible();
    await expect(page.getByRole("button", { name: "미리 보기" })).toHaveCount(0);
  }
  const id = "16400000-0000-4000-8000-000000000000";
  for (const name of ["manager", "admin", undefined] as const) {
    expect((await get(`/api/academic/archive/${id}/file`, name)).status).toBe(404);
  }
});

test("빈 화면, 쓰기 없는 미리보기, 승인된 계획만 반영한다", async () => {
  await control({ enabled: true });
  await page.goto(`${origin}/admin/academics/students`);
  await page.getByRole("link", { name: "과거 과제 아카이브" }).click();
  await expect(page.getByText("저장된 아카이브 자료가 없습니다.")).toBeVisible();
  await expect(page.getByText("현재 과제 현황이 아닙니다.")).toBeVisible();
  await shot("01-empty");

  await page.getByRole("link", { name: "원본 동기화" }).click();
  await expect(page.getByText("새 항목으로 나타나고")).toBeVisible();
  await page.getByRole("button", { name: "미리 보기" }).click();
  await expect(page.getByText("저장 예정: 추가 4건 · 갱신 0건")).toBeVisible();
  await expect(page.getByText("이 원본에서 확인한 기수: 19기, 20기")).toBeVisible();
  await expect(page.getByText("확인하지 못한 기수: 16기, 17기, 18기")).toBeVisible();
  await expect(page.getByText("이 계획은 아직 반영할 수 없습니다.")).toBeVisible();
  await expect(page.getByRole("button", { name: "확인한 계획 반영" })).toHaveCount(0);
  expect(await count()).toBe("0/0");
  await page.getByText(/확인할 항목 \d+건/).click();
  await shot("02-preview-blocked");

  const planHash = (await page.getByText(/^계획 식별값:/).innerText()).split(": ")[1];
  await control({ approvedPlanHash: planHash });
  await page.getByRole("button", { name: "다시 미리 보기" }).click();
  const apply = page.getByRole("button", { name: "확인한 계획 반영" });
  await apply.click(); // 확인란을 선택하지 않으면 제출되지 않습니다.
  expect(await count()).toBe("0/0");
  await page.getByLabel("미리보기의 추가·갱신 건수와 검토 항목을 확인했습니다.").check();
  await shot("03-preview-apply");
  await apply.click();
  await expect(page.getByText("반영했습니다. 추가 4건 · 갱신 0건.")).toBeVisible();
  expect(await count()).toBe("4/0");
  await control({ approvedPlanHash: "" });
});

test("조건 검색, 버전, 수동 연결과 학생별 이력", async () => {
  await page.goto(`${origin}${BASE}`);
  const list = page.getByRole("list", { name: "아카이브 자료" }).getByRole("listitem");
  await expect(list).toHaveCount(4);
  await expect(page.getByText("메일에만 있음")).toBeVisible();
  await shot("04-list");

  await page.getByLabel("기수").selectOption("20");
  await page.getByLabel("분야").selectOption("고전");
  await page.getByLabel("과제명").fill("서평");
  await page.getByLabel("수업일").fill("2025-03-08");
  await page.getByRole("button", { name: "조회" }).click();
  await expect(list).toHaveCount(2);
  await page.getByLabel("버전").selectOption("PREVIOUS");
  await page.getByRole("button", { name: "조회" }).click();
  await expect(list).toHaveCount(1);
  await page.getByLabel("과제명").fill("없는 과제");
  await page.getByRole("button", { name: "조회" }).click();
  await expect(page.getByText("조건에 맞는 자료가 없습니다.")).toBeVisible();
  await page.goto(`${origin}${BASE}?cohort=abc`);
  await expect(page.getByText("조회 조건이 올바르지 않습니다.")).toBeVisible();

  const final = await itemId("합성 고전 서평");
  await page.goto(`${origin}${BASE}/${final}`);
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await expect(page.getByRole("link", { name: /이전 버전 · 2025-03-09/ })).toBeVisible();
  const student = page.getByLabel("연결할 학생");
  await expect(student).toHaveValue("");
  // 같은 화면에서 이어지는 작업은 갱신된 버전으로 저장되어야 합니다.
  await page.getByLabel("과제 구분").selectOption("INDIVIDUAL");
  await page.getByRole("button", { name: "구분 확인" }).click();
  await expect(page.getByText("과제 구분을 확인했습니다.")).toBeVisible();
  await expect(page.getByText("개인 (확인함)")).toBeVisible();
  await student.selectOption({ label: studentA });
  await page.getByLabel("근거를 확인했으며").check();
  await page.getByRole("button", { name: "연결 승인" }).click();
  await expect(page.getByRole("button", { name: "시험 학생 가 연결 해제" })).toBeVisible();
  // 개인 과제의 두 번째 연결은 거부합니다.
  await student.selectOption({ label: unlinked });
  await page.getByLabel("근거를 확인했으며").check();
  await page.getByRole("button", { name: "연결 승인" }).click();
  await expect(page.getByRole("alert").getByText("개인 과제에는 한 명만")).toBeVisible();
  await shot("05-detail-linked");

  await page.goto(`${origin}${BASE}`);
  await page
    .getByLabel("학생별 이력")
    .selectOption({ label: `시험 학생 가 · 식별자 끝 ${academicG1Ids.studentA.slice(-8)}` });
  await page.getByRole("button", { name: "조회" }).click();
  await expect(list).toHaveCount(1);
  await expect(page.getByText("조원 전원의 실적이 아닙니다.")).toBeVisible();
  await shot("06-student-history");
});

test("낡은 화면의 저장은 거부하고 새로고침을 안내한다", async () => {
  const group = await itemId("합성 조별 발표");
  await page.goto(`${origin}${BASE}/${group}`);
  const other = await context.newPage();
  await other.goto(`${origin}${BASE}/${group}`);
  await other.getByLabel("과제 구분").selectOption("GROUP");
  await other.getByRole("button", { name: "구분 확인" }).click();
  await expect(other.getByText("과제 구분을 확인했습니다.")).toBeVisible();
  await other.close();

  await page.getByLabel("연결할 학생").selectOption({ label: studentA });
  await page.getByLabel("근거를 확인했으며").check();
  await page.getByRole("button", { name: "연결 승인" }).click();
  await expect(page.getByRole("alert").getByText("화면을 연 뒤 이 항목이 바뀌어")).toBeVisible();
  expect(await count()).toBe("4/1");
  await shot("07-stale");
  // 최신 버전을 다시 읽었으므로 곧바로 다시 승인할 수 있습니다.
  await page.getByLabel("연결할 학생").selectOption({ label: studentA });
  await page.getByLabel("근거를 확인했으며").check();
  await page.getByRole("button", { name: "연결 승인" }).click();
  await expect(page.getByRole("button", { name: "시험 학생 가 연결 해제" })).toBeVisible();
  await expect(page.getByText("조원 전원의 실적으로 보지 않습니다.")).toBeVisible();
});

test("승인자는 한글 이름으로 내려받고 다른 주체는 거부된다", async () => {
  const final = await itemId("합성 고전 서평");
  const file = `/api/academic/archive/${final}/file`;
  await page.goto(`${origin}${BASE}/${final}`);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("link", { name: "원본 내려받기" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe(archiveFiles[0].name);
  expect(readFileSync(await download.path(), "utf8")).toBe(archiveFiles[0].content);
  const response = await get(file, "manager");
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  await response.body?.cancel();

  expect((await get(file)).status).toBe(401);
  for (const name of ["pending", "admin", "faculty", "studentA", "studentB"] as const) {
    expect((await get(file, name)).status, name).toBe(403);
    const screen = await get(`${BASE}/${final}`, name);
    expect(screen.status, name).not.toBe(200);
    expect(await screen.text()).not.toContain("합성 고전 서평");
  }
  expect((await get(BASE)).status).not.toBe(200);

  // 세션이 남아 있어도 승인이 철회되면 거부합니다.
  await sql(`UPDATE users SET role='PENDING' WHERE id='${personas.manager.id}'`);
  expect((await get(file, "manager")).status).toBe(403);
  expect((await get(BASE, "manager")).status).not.toBe(200);
  await sql(`UPDATE users SET role='FACULTY' WHERE id='${personas.manager.id}'`);

  await control({ changed: archiveFiles[0].id });
  const changed = await get(file, "manager");
  expect(changed.status).toBe(409);
  expect(await changed.text()).toContain("원본이 변경되었습니다.");
  await control({ changed: "", removed: archiveFiles[0].id });
  expect((await get(file, "manager")).status).toBe(409);
  await control({ removed: "" });
});

test("원본이 바뀌면 재확인하고 다시 승인한다", async () => {
  await control({ changed: archiveFiles[0].id });
  await page.goto(`${origin}${BASE}/sync`);
  await page.getByRole("button", { name: "미리 보기" }).click();
  await expect(page.getByText("저장 예정: 추가 0건 · 갱신 1건")).toBeVisible();
  await control({
    approvedPlanHash: (await page.getByText(/^계획 식별값:/).innerText()).split(": ")[1],
  });
  await page.getByRole("button", { name: "다시 미리 보기" }).click();
  await page.getByLabel("미리보기의 추가·갱신 건수와 검토 항목을 확인했습니다.").check();
  await page.getByRole("button", { name: "확인한 계획 반영" }).click();
  await expect(page.getByText("반영했습니다. 추가 0건 · 갱신 1건.")).toBeVisible();

  await page.goto(`${origin}${BASE}?link=RECHECK`);
  await page.getByRole("link", { name: title }).click();
  await expect(page.getByText("연결한 뒤 원본이 바뀌었습니다.")).toBeVisible();
  await shot("08-recheck");
  await page.getByRole("button", { name: "시험 학생 가 연결 다시 승인" }).click();
  await expect(page.getByText("학적 연결을 승인했습니다.")).toBeVisible();
  await expect(page.getByText("연결한 뒤 원본이 바뀌었습니다.")).toHaveCount(0);
  await page.getByRole("button", { name: "시험 학생 가 연결 해제" }).click();
  await expect(page.getByText("연결된 학적이 없습니다(미연결).")).toBeVisible();
});

test("클라이언트가 받은 응답에 원본 식별자·출처 키·토큰이 없다", async () => {
  const keys = (
    await sql(`SELECT string_agg(concat_ws(',', source_key, source_scope, content_hash, md5, sha256),
      ',') FROM academic_archive_items`)
  ).split(",");
  expect(received.length).toBeGreaterThan(10);
  const all = received.join("\n");
  for (const secret of [
    ...keys,
    ...archiveFiles.map((file) => file.id),
    "synthetic-root-0000",
    "drive.google.com",
    "qa-archive",
  ]) {
    expect(all.includes(secret), secret).toBe(false);
  }
});
