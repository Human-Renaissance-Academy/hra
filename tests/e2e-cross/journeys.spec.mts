/**
 * Web과 모바일이 같은 격리 백엔드를 공유하는 사용자 여정입니다(합성 데이터 전용).
 * "모바일"은 apps/mobile의 클라이언트 코드를 Node에서 실행하는 HTTP 계약 검증이며 앱 화면 E2E가 아닙니다.
 */
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { nodeFiles } from "../../apps/mobile/e2e/node-files";
import { ApiError } from "../../apps/mobile/src/api/errors";
import { downloadProtectedFile } from "../../apps/mobile/src/features/files/download-protected-file";
import {
  createProtectedRequest,
  type ProtectedFileTarget,
} from "../../apps/mobile/src/features/files/protected-request";
import {
  createBlobUploader,
  createFetchBlobTransport,
} from "../../apps/mobile/src/features/submission/blob-upload";
import { runSubmitFlow } from "../../apps/mobile/src/features/submission/submit-flow";
import { createSubmissionApi } from "../../apps/mobile/src/features/submission/submission-api";
import {
  buildZip,
  hwpxEntries,
  syntheticHwp,
  syntheticPdf,
} from "../support/academic-document-fixtures";
import { createAcademicG1Assignment } from "../support/academic-g1-fixture.mjs";
import { personas, qaIds } from "../support/qa/personas.mjs";
import {
  anonymousWeb,
  blockedBrowserHosts,
  browserBoundary,
  closeBrowserBoundary,
  digest,
  installMobileNetwork,
  memoryResumeStore,
  mobile,
  origin,
  signIn,
  sql,
  status,
  web,
  webUserId,
  type Persona,
} from "./support.mjs";

const pdf = Buffer.from(syntheticPdf());
let network: ReturnType<typeof installMobileNetwork>;
test.beforeAll(() => {
  network = installMobileNetwork();
});
test.beforeEach(async () => {
  await sql("DELETE FROM rate_limit_events");
});
test.afterEach(async () => {
  expect([...blockedBrowserHosts], "브라우저 외부 요청").toEqual([]);
  // route를 거치지 않는 리디렉션·WebSocket·API 요청은 프록시 경계가 기록합니다.
  expect((await browserBoundary()).denied, "브라우저 경계 밖 연결").toEqual([]);
});
test.afterAll(async () => {
  await network?.close();
  await closeBrowserBoundary();
});

/** 모바일 보호 다운로드를 임시 폴더에 받아 해시를 돌려줍니다. */
async function mobileDownload(
  client: Awaited<ReturnType<typeof mobile>>["client"],
  target: ProtectedFileTarget,
) {
  const folder = await mkdtemp(join(tmpdir(), "qa-cross-download-"));
  try {
    const file = await downloadProtectedFile({
      fs: nodeFiles(folder),
      request: createProtectedRequest(client, target),
      fileNameHint: "내려받기.pdf",
    });
    return digest(await readFile(file.uri));
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** 실제 앱의 제출 흐름을 실행합니다. put/finalize에서 전송 중단을 주입할 수 있습니다. */
async function mobileSubmitter(client: Awaited<ReturnType<typeof mobile>>["client"]) {
  const folder = await mkdtemp(join(tmpdir(), "qa-cross-upload-"));
  const uri = join(folder, "input.pdf");
  await writeFile(uri, pdf);
  const fault = { put: "" as "" | "lost-request" | "lost-response", puts: 0 };
  const api = createSubmissionApi(client);
  const store = memoryResumeStore();
  const upload = createBlobUploader({
    now: Date.now,
    generateId: randomUUID,
    transport: createFetchBlobTransport(
      async (url, init) => {
        fault.puts++;
        const mode = fault.put;
        fault.put = "";
        if (mode === "lost-request") throw new Error("network down");
        const response = await fetch(url, init);
        if (mode === "lost-response") throw new Error("response lost");
        return response;
      },
      async (path) => new Blob([await readFile(path)]),
    ),
  });
  const deps = { api, store, upload, now: Date.now, generateId: randomUUID };
  const file = {
    uri,
    name: "교차 제출.pdf",
    sizeBytes: pdf.length,
    mimeType: "application/pdf" as const,
  };
  return {
    api,
    deps,
    store,
    fault,
    submit: (assignmentId: string, override: Partial<typeof deps> = {}) =>
      runSubmitFlow({ ...deps, ...override }, { kind: "new", assignmentId, file }),
    // 화면에서 같은 과제의 PDF를 골라 둔 상태면 assignmentId를 넘깁니다(앱을 다시 켜면 없음).
    resume: (assignmentId?: string) =>
      runSubmitFlow(deps, {
        kind: "resume",
        source: assignmentId ? { assignmentId, file } : undefined,
      }),
    cancel: () => runSubmitFlow(deps, { kind: "cancel" }),
    cleanup: () => rm(folder, { recursive: true, force: true }),
  };
}

const submissionCount = async (assignmentId: string) =>
  Number(
    await sql(
      "SELECT count(*) FROM assignment_submissions s JOIN assignment_targets t ON t.id=s.assignment_target_id WHERE t.assignment_id=$1::uuid",
      [assignmentId],
    ),
  );

async function chooseAndSubmit(page: Page, assignmentId: string) {
  await page.goto(`/member/assignments/${assignmentId}`);
  await page
    .getByLabel("제출할 PDF 파일", { exact: true })
    .setInputFiles({ name: "웹 제출.pdf", mimeType: "application/pdf", buffer: pdf });
  await page.getByRole("button", { name: "최종 제출", exact: true }).click();
}

test("J1 관리자 웹 공지 등록이 학생·교수의 웹과 모바일에 같게 보인다", async ({ browser }) => {
  const title = `교차 QA 공지 ${randomUUID().slice(0, 8)}`;
  const body = "합성 공지 본문입니다.";
  const admin = await anonymousWeb(browser);
  const page = await admin.newPage();
  await page.goto("/admin/login");
  await page.locator("#email").fill(personas.admin.email);
  await page.locator("#password").fill("resource-qa-only-password");
  await page.getByRole("button", { name: "로그인", exact: true }).click();
  await page.waitForURL(
    (url) => url.pathname.startsWith("/admin") && url.pathname !== "/admin/login",
  );
  await page.goto("/admin/notices/new");
  await page.locator("#title").fill(title);
  await page.locator("[contenteditable=true]").first().fill(body);
  await page.locator("#status").click();
  await page.getByRole("option", { name: "게시됨" }).click();
  await page.getByRole("button", { name: "공지 저장", exact: true }).click();
  await page.waitForURL(/\/admin\/notices$/);
  expect(
    await sql("SELECT count(*) FROM notices WHERE title=$1", [title]),
    "저장 한 번은 공지 한 건",
  ).toBe("1");
  const id = await sql("SELECT id FROM notices WHERE title=$1", [title]);

  for (const persona of ["studentA", "faculty"] as Persona[]) {
    const context = await web(browser, persona);
    const view = await context.newPage();
    await view.goto("/notices");
    await expect(view.getByText(title).first()).toBeVisible();
    await view.goto(`/notices/${id}`);
    await expect(view.getByRole("main").getByText(title).first()).toBeVisible();
    await expect(view.getByText(body)).toBeVisible();
    // 발견 사항 기록: 가장 최신 공지의 "다음글"이 자기 자신을 가리키는지 남깁니다(이 여정의 판정 항목은 아님).
    console.log(
      "J1_NEXT_LINK_IS_SELF",
      (await view.locator(`a[href="/notices/${id}"]`).count()) > 0,
    );

    const phone = await mobile(persona);
    const list = await phone.client.GET("/api/v1/notices");
    expect(list.data?.notices.map((notice) => notice.id)).toContain(id);
    const detail = await phone.client.GET("/api/v1/notices/{id}", { params: { path: { id } } });
    expect(JSON.stringify(detail.data)).toContain(title);
    expect(JSON.stringify(detail.data)).toContain(body);
    await context.close();
  }
  await admin.close();
});

test("J2 교수 웹 강의자료 업로드를 학생이 웹과 모바일 API로 같은 원본으로 받는다", async ({
  browser,
}) => {
  const title = `교차 QA 강의자료 ${randomUUID().slice(0, 8)}`;
  // 고정 fixture 응답과 구분되도록 실행마다 다른 원본을 씁니다.
  const original = Buffer.concat([pdf, Buffer.from(`% ${randomUUID()}\n`)]);
  const faculty = await web(browser, "faculty");
  const page = await faculty.newPage();
  await page.goto("/resources");
  await page.getByRole("link", { name: "강의자료 등록", exact: true }).click();
  await page.locator("#title").fill(title);
  await page
    .locator("#file")
    .setInputFiles({ name: "교차 자료.pdf", mimeType: "application/pdf", buffer: original });
  await page.getByRole("button", { name: "강의 자료 올리기" }).click();
  await expect(page.getByText("강의 자료가 업로드되었습니다.", { exact: false })).toBeVisible({
    timeout: 30_000,
  });
  const id = await sql("SELECT id FROM class_materials WHERE title=$1", [title]);

  const student = await web(browser, "studentA");
  const view = await student.newPage();
  await view.goto("/resources");
  const materials = view.getByRole("button", { name: "강의 자료", exact: true });
  await expect(async () => {
    await materials.click();
    await expect(materials).toHaveAttribute("aria-pressed", "true", { timeout: 500 });
  }).toPass({ timeout: 10000 });
  await view.getByLabel("자료 검색").fill(title);
  await view.getByRole("table").getByRole("link", { name: title, exact: true }).click();
  await expect(view).toHaveURL(new RegExp(`/resources/class-materials/${id}$`));
  await expect(view.getByRole("heading", { name: title })).toBeVisible();
  const download = await student.request.get(`/api/resources/class-materials/${id}/download`);
  expect(download.status()).toBe(200);
  expect(digest(await download.body())).toBe(digest(original));

  // 홈페이지 관리자도 교수가 올린 같은 원본을 확인합니다.
  const admin = await web(browser, "admin");
  const reviewed = await admin.request.get(`/api/resources/class-materials/${id}/download`);
  expect(reviewed.status()).toBe(200);
  expect(digest(await reviewed.body())).toBe(digest(original));
  await admin.close();

  // 모바일 앱에는 강의자료 화면이 없습니다. 여기서는 공개 API 계약만 확인합니다.
  const phone = await mobile("studentA");
  const list = await phone.client.GET("/api/v1/resources/class-materials");
  expect(list.data?.classMaterials.map((item) => item.id)).toContain(id);
  const file = await phone.client.GET("/api/v1/resources/class-materials/{id}/file", {
    params: { path: { id } },
    parseAs: "arrayBuffer",
  });
  expect(digest(new Uint8Array(file.data as unknown as ArrayBuffer))).toBe(digest(original));
  await faculty.close();
  await student.close();
});

/** 지정 승인자가 웹 화면에서 과제를 만들고 공개합니다. */
async function publishAssignment(context: BrowserContext, title: string) {
  const page = await context.newPage();
  await page.goto("/admin/academics/assignments/new");
  await page.getByLabel("대상 기수", { exact: true }).selectOption(qaIds.cohortA);
  await page.getByLabel("과제 제목", { exact: true }).fill(title);
  await page.getByLabel("과제 안내", { exact: true }).fill("합성 안내");
  const due = new Date(Date.now() + 2 * 86_400_000 + 9 * 3_600_000).toISOString().slice(0, 16);
  await page.getByLabel("마감 일시 (한국시간)", { exact: true }).fill(due);
  await page.getByRole("button", { name: "초안 저장", exact: true }).click();
  await expect(page.getByRole("heading", { name: "과제 상세", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "공개 대상 확인", exact: true }).click();
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "확인한 대상으로 공개", exact: true }).click();
  await expect(page.getByText(/과제가 공개되었습니다\.|현재 상태: 공개/).first()).toBeVisible();
  await page.close();
  return sql("SELECT id FROM assignments WHERE title=$1", [title]);
}

test("J3 승인자 공개 과제를 모바일·웹에서 제출하고 반대편에서 확인하며 승인자만 열람한다", async ({
  browser,
}) => {
  const manager = await web(browser, "manager");
  const byMobile = await publishAssignment(manager, `교차 모바일 제출 ${randomUUID().slice(0, 8)}`);
  const byWeb = await publishAssignment(manager, `교차 웹 제출 ${randomUUID().slice(0, 8)}`);

  const phone = await mobile("studentA");
  const listed = await phone.client.GET("/api/v1/assignments", {
    params: { query: { pageSize: 50 } },
  });
  expect(listed.data?.assignments.map((item) => item.assignmentId)).toEqual(
    expect.arrayContaining([byMobile, byWeb]),
  );

  // 모바일 제출 → 웹 확인
  const submitter = await mobileSubmitter(phone.client);
  const result = await submitter.submit(byMobile);
  await submitter.cleanup();
  if (result.kind !== "success") throw new Error(`mobile submit ${result.kind}`);
  const student = await web(browser, "studentA");
  const page = await student.newPage();
  await page.goto(`/member/assignments/${byMobile}`);
  await expect(page.getByRole("heading", { name: "제출 완료", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "교차 제출.pdf 다운로드" })).toBeVisible();

  // 웹 제출 → 모바일 확인
  await chooseAndSubmit(page, byWeb);
  await expect(page.getByRole("heading", { name: "제출 완료", exact: true })).toBeVisible();
  const mine = await phone.client.GET("/api/v1/assignments/{id}/submission", {
    params: { path: { id: byWeb } },
  });
  expect(mine.data?.submission).not.toBeNull();
  expect(mine.data?.file?.fileId).toBeTruthy();
  expect(
    await mobileDownload(phone.client, {
      kind: "submission",
      submissionId: mine.data!.submission!.submissionId,
      fileId: mine.data!.file!.fileId,
    }),
  ).toBe(digest(pdf));

  // 학사 승인자가 모바일·웹 제출을 모두 확인합니다.
  const staff = await manager.newPage();
  for (const assignmentId of [byMobile, byWeb]) {
    await staff.goto(`/admin/academics/assignments/${assignmentId}/submissions`);
    await expect(
      staff.locator("tbody tr").filter({ hasText: "시험 학생 가" }).locator("td").nth(2),
    ).toHaveText("제출");
  }

  // 파일 열람: 본인과 지정 승인자만
  const { submissionId, file } = result.submission;
  const studentPath = `/api/academic/submissions/${submissionId}/file/${file.fileId}`;
  const reviewPath = `/api/academic/reviews/submissions/${submissionId}/file/${file.fileId}`;
  const observed: Record<string, number[]> = {};
  for (const persona of [
    "studentA",
    "manager",
    "peerA",
    "studentB",
    "faculty",
    "admin",
    "anon",
  ] as const) {
    const context = persona === "anon" ? await anonymousWeb(browser) : await web(browser, persona);
    const codes: number[] = [];
    for (const path of [studentPath, reviewPath]) {
      codes.push((await context.request.get(path, { maxRedirects: 0 })).status());
    }
    if (persona !== "anon") {
      const client = (await mobile(persona)).client;
      codes.push(
        await status(
          client.GET("/api/v1/submissions/{id}/files/{fileId}", {
            params: { path: { id: submissionId, fileId: file.fileId } },
            parseAs: "arrayBuffer",
          }),
        ),
      );
    }
    observed[persona] = codes;
    await context.close();
  }
  console.log("J3_FILE_ACCESS", JSON.stringify(observed));
  // 열 순서: 학생 제출 경로, 교수 검토 경로, 모바일 v1(익명은 앞의 두 개만).
  expect(observed).toEqual({
    studentA: [200, 404, 200],
    manager: [200, 404, 200],
    peerA: [404, 404, 404],
    studentB: [404, 404, 404],
    faculty: [403, 404, 403],
    admin: [403, 404, 403],
    anon: [401, 401],
  });
  await student.close();
  await manager.close();
});

/** 관리자가 회원 관리 화면의 그룹 선택으로 역할·기수를 바꿉니다. */
async function changeGroup(
  admin: BrowserContext,
  persona: Persona,
  option: string,
  expectedSql: string,
) {
  const page = await admin.newPage();
  await page.goto("/admin/users");
  const row = page.locator("tbody tr").filter({ hasText: personas[persona].email });
  await row.getByRole("combobox").click();
  await page.getByRole("option", { name: option, exact: true }).click();
  await expect
    .poll(() =>
      sql("SELECT role||':'||COALESCE(cohort_id::text,'') FROM users WHERE id=$1::uuid", [
        personas[persona].id,
      ]),
    )
    .toBe(expectedSql);
  await page.close();
}

test("J4 웹에서 기수·역할을 바꾸면 기존 웹·모바일 세션이 회수되고 새 권한만 적용된다", async ({
  browser,
}) => {
  const admin = await web(browser, "admin");
  // 기수에 직접 묶인 자료는 주차별 텍스트입니다(학사 과제 대상은 공개 시점의 수강 명부로 고정).
  const own = { params: { path: { id: qaIds.content.weekly } } };
  const other = { params: { path: { id: qaIds.weeklyOtherCohort } } };
  const webPath = (id: string) => `/api/v1/resources/weekly-texts/${id}`;
  const oldWeb = await web(browser, "peerA");
  const oldPhone = await mobile("peerA");
  expect(await status(oldPhone.client.GET("/api/v1/resources/weekly-texts/{id}", own))).toBe(200);
  expect(await status(oldPhone.client.GET("/api/v1/resources/weekly-texts/{id}", other))).toBe(404);
  expect((await oldWeb.request.get(webPath(qaIds.content.weekly))).status()).toBe(200);

  try {
    await changeGroup(admin, "peerA", "21기", `MEMBER:${qaIds.cohortB}`);
    // 기존 웹 세션
    expect(await webUserId(oldWeb)).toBeUndefined();
    const page = await oldWeb.newPage();
    await page.goto(`/resources/weekly-texts/${qaIds.content.weekly}`);
    await expect(page).toHaveURL(/\/login/);
    // 기존 모바일 세션: 401 → 갱신 401 → 앱 세션 정리
    expect(await status(oldPhone.client.GET("/api/v1/resources/weekly-texts/{id}", own))).toBe(401);
    expect(oldPhone.session.getSnapshot().status).toBe("signedOut");
    expect(await oldPhone.store.read()).toBeNull();
    // 새 로그인은 새 기수만 봅니다.
    const nextPhone = await mobile("peerA");
    expect(await status(nextPhone.client.GET("/api/v1/resources/weekly-texts/{id}", own))).toBe(
      404,
    );
    expect(await status(nextPhone.client.GET("/api/v1/resources/weekly-texts/{id}", other))).toBe(
      200,
    );
    const nextWeb = await web(browser, "peerA");
    expect((await nextWeb.request.get(webPath(qaIds.content.weekly))).status()).toBe(404);
    expect((await nextWeb.request.get(webPath(qaIds.weeklyOtherCohort))).status()).toBe(200);

    await changeGroup(admin, "peerA", "승인 대기", "PENDING:");
    expect(await webUserId(nextWeb)).toBeUndefined();
    expect(await status(nextPhone.client.GET("/api/v1/me"))).toBe(401);
    expect(nextPhone.session.getSnapshot().status).toBe("signedOut");
    const pending = await mobile("peerA");
    expect(await status(pending.client.GET("/api/v1/resources/weekly-texts/{id}", other))).toBe(
      403,
    );
    await nextWeb.close();
  } finally {
    await sql(
      "UPDATE users SET role='MEMBER', cohort_id=$2::uuid, session_version=session_version+1 WHERE id=$1::uuid",
      [personas.peerA.id, qaIds.cohortA],
    );
  }
  await oldWeb.close();
  await admin.close();
});

test("J5 웹에서 올린 수업일지 문서와 수정본을 모바일 목록·상세·다운로드가 최신으로 보여준다", async ({
  browser,
}) => {
  const title = `교차 수업일지 ${randomUUID().slice(0, 8)}`;
  const tagged = (bytes: Uint8Array) => Buffer.from(bytes);
  // 문서 검증기는 %%EOF 뒤의 자료를 거부하므로 식별 주석은 그 앞에 넣습니다.
  const unique = () => Buffer.from(pdf.toString().replace("%%EOF", `% ${randomUUID()}\n%%EOF`));
  const firstPdf = unique();
  const secondPdf = unique();
  const hwp = tagged(syntheticHwp().bytes);
  const hwpx = tagged(buildZip(hwpxEntries()));
  const author = await web(browser, "studentA");
  const page = await author.newPage();
  await page.goto("/resources/class-logs");
  await page.getByText("파일로 수업일지 등록").click();
  const form = page.locator("form").filter({ hasText: "수업일지 파일 등록" });
  await form.locator("input[name=classDay]").fill("2026-12-20");
  await form.locator("input[name=weekNumber]").fill("7");
  await form.locator("input[name=title]").fill(title);
  await form
    .locator("input[name=pdf]")
    .setInputFiles({ name: "일지.pdf", mimeType: "application/pdf", buffer: firstPdf });
  await form
    .locator("input[name=hangul]")
    .setInputFiles({ name: "일지.hwp", mimeType: "application/x-hwp", buffer: hwp });
  await form.getByRole("button", { name: "수업일지 등록" }).click();
  await page.waitForURL(/\/resources\/[0-9a-f-]{36}$/, { timeout: 60_000 });
  const id = new URL(page.url()).pathname.split("/").pop()!;

  const phone = await mobile("studentA");
  const read = async () =>
    (await phone.client.GET("/api/v1/resources/class-logs/{id}", { params: { path: { id } } }))
      .data!;
  const summary = async () =>
    (await phone.client.GET("/api/v1/resources/class-logs")).data!.classLogs.find(
      (log) => log.id === id,
    );
  expect(await summary()).toMatchObject({ title, hasPdf: true, hangulFormat: "HWP" });
  const version1 = (await read()).revisions.reduce((a, b) => (a.version > b.version ? a : b));
  expect(await mobileDownload(phone.client, { kind: "classLog", id: version1.pdf!.id })).toBe(
    digest(firstPdf),
  );
  expect(await mobileDownload(phone.client, { kind: "classLog", id: version1.hangul!.id })).toBe(
    digest(hwp),
  );

  await page.getByText("수정본 등록", { exact: true }).first().click();
  const revision = page.locator("form").filter({ has: page.locator("textarea[name=changeNote]") });
  await revision.locator("textarea[name=changeNote]").fill("수정본");
  await revision
    .locator("input[name=pdf]")
    .setInputFiles({ name: "일지-수정.pdf", mimeType: "application/pdf", buffer: secondPdf });
  await revision
    .locator("input[name=hangul]")
    .setInputFiles({ name: "일지-수정.hwpx", mimeType: "application/hwp+zip", buffer: hwpx });
  await revision.getByRole("button", { name: "수정본 등록" }).click();
  await expect.poll(async () => (await read()).revisions.length, { timeout: 60_000 }).toBe(2);

  expect(await summary()).toMatchObject({ hasPdf: true, hangulFormat: "HWPX" });
  const latest = (await read()).revisions.reduce((a, b) => (a.version > b.version ? a : b));
  expect(latest.version).toBeGreaterThan(version1.version);
  expect(await mobileDownload(phone.client, { kind: "classLog", id: latest.pdf!.id })).toBe(
    digest(secondPdf),
  );
  expect(await mobileDownload(phone.client, { kind: "classLog", id: latest.hangul!.id })).toBe(
    digest(hwpx),
  );
  const webFile = await author.request.get(
    `/api/resources/class-log-documents/${latest.hangul!.id}/download`,
  );
  expect(webFile.status()).toBe(200);
  expect(digest(await webFile.body())).toBe(digest(hwpx));
  await author.close();
});

test("J6 모바일 전체 로그아웃은 두 모바일 세션을 회수하며 웹 세션은 유지한다", async ({
  browser,
}) => {
  const webSession = await web(browser, "studentA");
  const first = await mobile("studentA");
  const second = await mobile("studentA");
  const oldAccess = await second.session.getAccessToken();
  const oldRefresh = (await second.store.read())!.refreshToken;
  const before = await fetch(`${origin}/api/v1/me`, {
    headers: { Authorization: `Bearer ${oldAccess}` },
  });
  expect(before.status).toBe(200);
  await first.session.logoutAll();
  expect(await first.store.read()).toBeNull();
  const me = await fetch(`${origin}/api/v1/me`, {
    headers: { Authorization: `Bearer ${oldAccess}` },
  });
  expect(me.status).toBe(401);
  await expect(second.session.refresh()).rejects.toMatchObject({ status: 401 });
  expect(second.session.getSnapshot().status).toBe("signedOut");
  const refresh = await fetch(`${origin}/api/v1/auth/refresh`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ refreshToken: oldRefresh }),
  });
  expect(refresh.status).toBe(401);
  // 설계된 경계: 모바일 전체 로그아웃은 웹 쿠키 세션을 회수하지 않습니다(웹에는 전체 로그아웃 화면이 없습니다).
  expect(await webUserId(webSession)).toBe(personas.studentA.id);
  await webSession.close();
});

test("J7 같은 브라우저에서 계정을 바꾸면 이전 사용자의 데이터·파일·재개 기록이 노출되지 않는다", async ({
  browser,
}) => {
  const assignmentId = await createAcademicG1Assignment(sql);
  const context = await web(browser, "studentA");
  const page = await context.newPage();
  // A: 제출 확정 직전에 끊어 재개 기록(sessionStorage)을 남깁니다.
  await page.route("**/member/assignments/*", async (route) => {
    if (
      route.request().method() === "POST" &&
      route.request().postData()?.includes("uploadIntentId")
    )
      await route.abort("failed");
    else await route.fallback();
  });
  await chooseAndSubmit(page, assignmentId);
  await expect(page.getByRole("button", { name: "같은 요청으로 제출 다시 확인" })).toBeVisible();
  await page.unroute("**/member/assignments/*");
  const aKeys = await page.evaluate(() => Object.keys(sessionStorage));
  expect(aKeys.length).toBeGreaterThan(0);

  // 쿠키를 비워 세션을 끝냅니다
  await context.clearCookies();
  expect(await webUserId(context)).toBeUndefined();
  await signIn(context, "peerA");
  await page.goto(`/member/assignments/${assignmentId}`);
  await expect(page.getByRole("button", { name: "최종 제출", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "같은 요청으로 제출 다시 확인" })).toHaveCount(0);
  await expect(page.getByText("웹 제출.pdf")).toHaveCount(0);
  console.log(
    "J7_WEB_STORAGE",
    JSON.stringify({
      before: aKeys.length,
      after: await page.evaluate(() => Object.keys(sessionStorage).length),
    }),
  );

  // A가 이미 제출한 파일은 같은 브라우저의 B에게 보이지 않습니다.
  const other = await createAcademicG1Assignment(sql);
  const phone = await mobile("studentA");
  const submitter = await mobileSubmitter(phone.client);
  const result = await submitter.submit(other);
  await submitter.cleanup();
  if (result.kind !== "success") throw new Error(`mobile submit ${result.kind}`);
  const file = `/api/academic/submissions/${result.submission.submissionId}/file/${result.submission.file.fileId}`;
  expect((await context.request.get(file)).status()).toBe(404);
  const mine = await context.request.get(`/api/v1/assignments/${other}/submission`);
  expect((await mine.json()).submission).toBeNull();
  await context.close();
});

test("J8 모바일: 전송·확정 중 연결이 끊겨도 재시도 후 최종 제출은 한 건이다", async () => {
  const phone = await mobile("studentA");
  const submitter = await mobileSubmitter(phone.client);
  try {
    // 전송 응답만 유실: 서버 검증으로 성공을 확인하고 다시 보내지 않습니다.
    const lostResponse = await createAcademicG1Assignment(sql);
    submitter.fault.put = "lost-response";
    expect((await submitter.submit(lostResponse)).kind).toBe("success");
    expect(submitter.fault.puts).toBe(1);
    expect(await submissionCount(lostResponse)).toBe(1);

    // 전송 자체가 실패: 같은 PDF를 고르지 않은 재개는 검증만 하므로 실패가 유지됩니다.
    const lostRequest = await createAcademicG1Assignment(sql);
    submitter.fault.put = "lost-request";
    expect(await submitter.submit(lostRequest)).toMatchObject({
      kind: "error",
      canResume: true,
      error: { status: 503, code: "STORAGE_UNAVAILABLE" },
    });
    expect(await submitter.resume()).toMatchObject({ kind: "error", canResume: true });
    expect(submitter.fault.puts).toBe(2);
    expect(await submissionCount(lostRequest)).toBe(0);
    // 대상당 60초 4회(토큰·검증) 상한이 있어 60초 경과를 대신합니다.
    await sql("DELETE FROM rate_limit_events");
    // 같은 PDF를 고른 재개는 같은 의도로 파일을 다시 전송해 한 건만 제출합니다.
    expect((await submitter.resume(lostRequest)).kind).toBe("success");
    expect(submitter.fault.puts).toBe(3);
    expect(await submissionCount(lostRequest)).toBe(1);

    // 전송 전에 멈춤(토큰 발급 429): 같은 PDF로 재개하면 처음 전송해 성공합니다.
    await sql("DELETE FROM rate_limit_events");
    const limited = await createAcademicG1Assignment(sql);
    const stopped = await submitter.submit(limited, {
      api: {
        ...submitter.api,
        clientToken: async () => {
          throw new ApiError({ status: 429, code: "RATE_LIMITED" });
        },
      },
    });
    expect(stopped).toMatchObject({ kind: "error", canResume: true, error: { status: 429 } });
    expect(submitter.fault.puts).toBe(3);
    expect((await submitter.resume(limited)).kind).toBe("success");
    expect(submitter.fault.puts).toBe(4);
    expect(await submissionCount(limited)).toBe(1);

    // 확정 응답 유실: 같은 키로 재개하면 replayed이며 중복이 없습니다.
    await sql("DELETE FROM rate_limit_events"); // 업로드 요청 상한은 과제를 넘어 누적됩니다.
    const lostFinalize = await createAcademicG1Assignment(sql);
    const interrupted = await submitter.submit(lostFinalize, {
      api: {
        ...submitter.api,
        finalize: async (body) => {
          await submitter.api.finalize(body);
          throw new ApiError({ status: 0, code: "NETWORK" });
        },
      },
    });
    expect(interrupted).toMatchObject({ kind: "error", canResume: true });
    expect(await submitter.resume()).toMatchObject({
      kind: "success",
      submission: { replayed: true },
    });
    expect(await submissionCount(lostFinalize)).toBe(1);
  } finally {
    await submitter.cleanup();
  }
});

test("J8 웹: 확정 응답이 끊겨도 같은 요청 재확인 후 최종 제출은 한 건이다", async ({ browser }) => {
  const assignmentId = await createAcademicG1Assignment(sql);
  const context = await web(browser, "studentA");
  const page = await context.newPage();
  let dropped = 0;
  await page.route("**/member/assignments/*", async (route) => {
    const request = route.request();
    if (!dropped && request.method() === "POST" && request.postData()?.includes("uploadIntentId")) {
      dropped++;
      await route.fetch(); // 서버는 확정하고 브라우저만 응답을 잃습니다.
      await route.abort("failed");
    } else await route.fallback();
  });
  await chooseAndSubmit(page, assignmentId);
  const retry = page.getByRole("button", { name: "같은 요청으로 제출 다시 확인" });
  const done = page.getByRole("heading", { name: "제출 완료", exact: true });
  await expect(retry).toBeVisible();
  await retry.click();
  await expect(done).toBeVisible();
  expect(dropped).toBe(1);
  expect(await submissionCount(assignmentId)).toBe(1);
  const phone = await mobile("studentA");
  const mine = await phone.client.GET("/api/v1/assignments/{id}/submission", {
    params: { path: { id: assignmentId } },
  });
  expect(mine.data?.submission).not.toBeNull();
  await context.close();
});

test("J8 웹: 파일 전송 요청이 한 번 끊겨도 최종 제출은 한 건이다", async ({ browser }) => {
  const assignmentId = await createAcademicG1Assignment(sql);
  const context = await web(browser, "studentA");
  const page = await context.newPage();
  let dropped = 0;
  await page.route("https://vercel.com/api/blob/**", async (route) => {
    if (!dropped && route.request().method() === "PUT") {
      dropped++;
      await route.abort("failed");
    } else await route.fallback();
  });
  await chooseAndSubmit(page, assignmentId);
  // 브라우저 SDK의 자체 재시도 또는 화면의 다시 확인 중 하나로 복구합니다.
  await expect(page.getByRole("heading", { name: "제출 완료", exact: true })).toBeVisible({
    timeout: 60_000,
  });
  expect(dropped).toBe(1);
  expect(await submissionCount(assignmentId)).toBe(1);
  await context.close();
});
