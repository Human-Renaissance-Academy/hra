/**
 * PC 브라우저 핵심 여정(Chromium·Firefox·WebKit). 격리 QA 환경과 합성 데이터에서만 실행합니다.
 * 학사 제출·파일 경계(G1), 자료실 반응형(#601), 헤더·FAQ 키보드 등 기존 spec의 사례는 반복하지 않습니다.
 */
import { prepareHomeAfterLectureDismissal } from "../support/home-lectures.js";
import { readFile } from "node:fs/promises";
import {
  apiLogin,
  createTodayLesson,
  createUser,
  expect,
  expectAdminDenied,
  expectNoOverflow,
  fillWhenReady,
  personaPassword,
  personas,
  qaIds,
  resetRateLimit,
  sql,
  test,
  uiLogin,
  unnamedElements,
} from "../support/qa-web-test.mjs";

test.beforeEach(async () => {
  await resetRateLimit();
});

test.describe("비로그인 공개 화면", () => {
  test("핵심 공개 화면이 합성 콘텐츠·한국어 문서 구조·접근 가능한 이름을 가진다", async ({
    page,
  }) => {
    await prepareHomeAfterLectureDismissal(page);
    for (const [path, text] of [
      ["/", "HRA"],
      ["/notices", "경로 시험 공지"],
      [`/notices/${qaIds.content.notice}`, "시험 공지 본문"],
      ["/faq", "시험 질문"],
      ["/recruitment", "합성 모집 안내"],
      ["/faculty", "경로 시험 교수"],
    ]) {
      const response = await page.goto(path);
      expect(response?.status(), path).toBe(200);
      await expect(page.locator("main")).toContainText(text);
      await expect(page.locator("html")).toHaveAttribute("lang", "ko");
      await expect(page.getByRole("heading", { level: 1 }), `${path} 제목`).toHaveCount(1);
      expect(await unnamedElements(page), path).toEqual([]);
    }
  });

  test("교수진 분류 선택 상태를 보조기술에 알린다", async ({ page }) => {
    await page.goto("/faculty");
    const classics = page.getByRole("button", { name: /^고전 읽기/ });
    const lecture = page.getByRole("button", { name: /^특강/ });
    await expect(classics).toHaveAttribute("aria-pressed", "true");
    await expect(async () => {
      await lecture.click();
      await expect(lecture).toHaveAttribute("aria-pressed", "true", { timeout: 500 });
    }).toPass();
    await expect(classics).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator("main")).not.toContainText("경로 시험 교수");
  });

  test("달력은 월을 이동한 뒤 오늘로 돌아와 일정 상세를 보여준다", async ({ page }) => {
    const today = await createTodayLesson();
    await page.goto("/");
    const lectures = page.getByRole("dialog", { name: "이번 달 HRA 강의" });
    await expect(lectures).toContainText(today.title);
    await page.keyboard.press("Escape");
    await expect(lectures).toBeHidden();
    const reopen = page.getByRole("button", { name: "이번 달 강의" });
    await expect(reopen).toBeFocused();
    await reopen.press("Enter");
    await lectures.getByRole("button", { name: "전체 일정 보기" }).click();
    await expect(lectures).toBeHidden();
    await expect(page.getByRole("heading", { name: "HRA 일정", exact: true })).toBeFocused();

    const next = page.getByRole("button", { name: "다음 달 보기" });
    const main = page.locator("main");
    await expect(main.getByText(today.title)).toBeVisible();
    await expect(async () => {
      await next.click();
      await expect(main.getByText(today.title)).toBeHidden({ timeout: 2_000 });
    }).toPass();
    await page.getByRole("button", { name: "오늘", exact: true }).click();
    await expect(main.getByText(today.title)).toBeVisible();
    await today.remove();
  });

  test("공지 검색·빈 결과·페이지 이동이 뒤로가기와 새로고침에서 유지된다", async ({ page }) => {
    const marker = `검색표본${Date.now()}`;
    await sql(
      `INSERT INTO notices(id,title,content,status,author_id,created_at)
       SELECT gen_random_uuid(),$1||' '||n,'본문','PUBLISHED',$2::uuid,now()-make_interval(mins=>n)
       FROM generate_series(1,17) n`,
      [marker, personas.admin.id],
    );
    await page.goto("/notices");
    const search = page.getByPlaceholder("공지사항 검색...");
    const rows = page.getByRole("link", { name: new RegExp(marker) });
    await expect(async () => {
      await search.fill(marker);
      await search.press("Enter");
      await expect(page).toHaveURL(/\?q=/, { timeout: 2_000 });
    }).toPass();
    await expect(rows).toHaveCount(15);
    await page.getByRole("link", { name: "2", exact: true }).click();
    await expect(rows).toHaveCount(2);
    await page.reload();
    await expect(rows).toHaveCount(2);
    await expect(search).toHaveValue(marker);
    await rows.first().click();
    await expect(page.getByRole("heading", { name: new RegExp(marker) })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/page=2/);
    await expect(rows).toHaveCount(2);
    await page.getByRole("button", { name: "검색어 지우기" }).click();
    await expect(page).toHaveURL(/\/notices$/);
    await search.fill("없는검색어-합성");
    await search.press("Enter");
    await expect(page.getByText("검색 결과가 없습니다")).toBeVisible();
    await sql("DELETE FROM notices WHERE title LIKE $1||'%'", [marker]);
  });
});

test.describe("로그인·세션", () => {
  test("키보드만으로 빈 입력·틀린 비밀번호를 안내하고 로그인·로그아웃한다", async ({ page }) => {
    await page.goto("/admin/login");
    await page.waitForLoadState("networkidle");
    const email = page.getByLabel("이메일", { exact: true });
    const password = page.getByLabel("비밀번호", { exact: true });
    await email.press("Enter");
    await expect(page.getByText("이메일과 비밀번호를 입력해주세요")).toBeVisible();

    await fillWhenReady(page, "이메일", personas.admin.email);
    await password.fill("wrong-password-for-qa");
    await password.press("Enter");
    await expect(page.getByText("이메일 또는 비밀번호가 올바르지 않습니다")).toBeVisible();
    await expect(email).toHaveValue(personas.admin.email);

    await password.fill(personaPassword);
    await password.press("Enter");
    await page.waitForURL(/\/admin$/);
    await page.reload();
    await expect(page).toHaveURL(/\/admin$/);

    await page.goto("/mypage");
    await page.waitForLoadState("networkidle");
    await page.getByRole("main").getByRole("button", { name: "로그아웃" }).click();
    await page.waitForURL((url) => url.pathname === "/");
    // 뒤로 가거나 다시 열어도 보호 화면이 복원되지 않아야 합니다.
    await page.goto("/admin");
    await expect(page).toHaveURL(/\/login/);
    await page.goBack();
    await page.reload();
    await expect(page.getByRole("heading", { name: "마이페이지" })).toHaveCount(0);
  });

  test("쿠키 만료와 서버의 세션 버전 변경은 다음 화면에서 로그인을 요구한다", async ({
    page,
    context,
  }) => {
    const user = await createUser("MEMBER", qaIds.cohortA);
    await uiLogin(page, user.email, "/mypage");
    await expect(page.getByRole("heading", { name: "마이페이지" })).toBeVisible();
    await page.waitForLoadState("networkidle");
    await context.clearCookies();
    await page.reload();
    await expect(page).toHaveURL(/\/login/);

    await apiLogin(page, user.email);
    await page.goto("/mypage");
    await expect(page.getByRole("heading", { name: "마이페이지" })).toBeVisible();
    await sql("UPDATE users SET session_version=session_version+1 WHERE id=$1::uuid", [user.id]);
    await page.reload();
    await expect(page).toHaveURL(/\/login/);
  });
});

test.describe("직접 URL 접근", () => {
  const adminPaths = ["/admin", "/admin/users", "/admin/notices/new", "/admin/resources"];
  for (const persona of [null, "pending", "studentA", "faculty"] as const) {
    test(`${persona ?? "비로그인"}: 관리자·회원 화면 직접 접근 경계`, async ({ page }) => {
      if (persona) await apiLogin(page, personas[persona].email);
      for (const path of adminPaths) await expectAdminDenied(page, path, persona !== null);
      const member = persona === "studentA" || persona === "faculty";
      for (const path of ["/resources", "/mypage"]) {
        await page.goto(path);
        await expect(page, path).toHaveURL(
          member ? new RegExp(`${path}$`) : persona ? /\/pending$/ : /\/login/,
        );
      }
    });
  }
});

test.describe("학생", () => {
  test("자료 상세에서 파일을 내려받고 교수용 자료·교수 업로드 화면은 열 수 없다", async ({
    page,
  }) => {
    await uiLogin(page, personas.studentA.email, "/resources");
    await page.goto(`/resources/class-materials/${qaIds.content.material}`);
    const downloading = page.waitForEvent("download");
    await page.locator("a[download]").first().click();
    const download = await downloading;
    expect(download.suggestedFilename()).toBe("시험.pdf");
    expect((await readFile(await download.path())).subarray(0, 5).toString()).toBe("%PDF-");

    const hidden = await page.goto(`/resources/class-materials/${qaIds.materialFaculty}`);
    expect(hidden?.status()).toBe(404);
    await expect(page.getByText("교수용 시험 강의자료")).toHaveCount(0);
    await page.goto("/resources/class-materials");
    await expect(page).toHaveURL(/\/resources$/);
  });

  test("내 과제는 본인 기수의 공개 과제만 보이고 상세에서 새로고침해도 유지된다", async ({
    page,
  }) => {
    await apiLogin(page, personas.studentA.email);
    await page.goto("/resources");
    const main = page.locator("main");
    await main.getByRole("link", { name: "내 과제·제출 확인" }).click();
    await expect(page).toHaveURL(/\/member\/assignments$/);
    await expect(main.getByRole("link", { name: "G1 제출 수용 과제" })).toBeVisible();
    await expect(main).not.toContainText("다른 기수 비공개 안내");
    await expect(main).not.toContainText("미공개 과제 안내");
    await main.getByRole("link", { name: "G1 제출 수용 과제" }).click();
    await expect(page).toHaveURL(new RegExp(`/member/assignments/${qaIds.active}$`));
    await page.reload();
    await expect(main).toContainText("G1 제출 수용 과제");
    await page.goBack();
    await expect(page).toHaveURL(/\/member\/assignments$/);
    // 뒤로가기가 끝나기 전에 다음 주소를 열면 Firefox·WebKit이 탐색을 중단합니다.
    await expect(main.getByRole("heading", { name: "내 과제", level: 1 })).toBeVisible();
    await page.waitForLoadState("networkidle");
    const denied = await page.goto(`/member/assignments/${qaIds.other}`);
    expect(denied?.status()).toBe(404);
  });
});

test.describe("교수", () => {
  test("강의자료 등록은 필수값을 막고 저장소 실패를 안내하며 빈 행을 만들지 않는다", async ({
    page,
  }) => {
    await uiLogin(page, personas.faculty.email, "/resources/class-materials");
    const count = () => sql("SELECT count(*) FROM class_materials");
    const before = await count();
    const submit = page.getByRole("button", { name: "강의 자료 올리기" });
    await submit.click();
    expect(
      await page
        .getByLabel("제목")
        .evaluate((input: HTMLInputElement) => input.validity.valueMissing),
    ).toBe(true);
    const title = `업로드 실패 확인 ${Date.now()}`;
    await page.getByLabel("제목").fill(title);
    await page.getByLabel("파일").setInputFiles({
      name: "합성.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.4\n%%EOF\n"),
    });
    // 격리 환경에는 업로드 저장소가 없으므로 저장소 업로드 요청에 실패 응답을 돌려줍니다.
    await page.route("https://vercel.com/**", (route) =>
      route.fulfill({ status: 403, json: { error: { code: "forbidden" } } }),
    );
    await submit.click();
    await expect(page.locator("form").filter({ has: submit }).locator(".text-red-700")).toBeVisible(
      {
        timeout: 30_000,
      },
    );
    await expect(submit).toBeEnabled();
    expect(await count()).toBe(before);
  });
});

test.describe("관리자", () => {
  test("승인 대기 회원을 기수에 승인하면 그 회원이 자료실을 연다", async ({
    page,
    browser,
    guard,
  }) => {
    const user = await createUser("PENDING");
    await uiLogin(page, personas.admin.email);
    await page.goto("/admin/users");
    const row = page.getByRole("row").filter({ hasText: user.email });
    await expect(row).toContainText("승인 대기");
    await expect(async () => {
      await row.getByRole("combobox").click();
      await expect(page.getByRole("option", { name: "20기" })).toBeVisible({ timeout: 1_000 });
    }).toPass();
    await page.getByRole("option", { name: "20기" }).click();
    await expect(row).toContainText("멤버");
    await page.reload();
    await expect(row).toContainText("20기");

    // 삭제 확인 대화상자는 Escape로 닫히고 아무것도 지우지 않습니다.
    const remove = row.getByRole("button", { name: "삭제" });
    await expect(async () => {
      await remove.click();
      await expect(page.getByRole("dialog")).toBeVisible({ timeout: 1_000 });
    }).toPass();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(remove).toBeFocused();
    expect(await sql("SELECT role FROM users WHERE id=$1::uuid", [user.id])).toBe("MEMBER");

    const member = await browser.newContext({ baseURL: test.info().project.use.baseURL });
    try {
      await guard(member);
      const memberPage = await member.newPage();
      await apiLogin(memberPage, user.email);
      await memberPage.goto("/resources");
      await expect(
        memberPage.getByRole("heading", { name: "자료실", exact: true, level: 1 }),
      ).toBeVisible();
    } finally {
      await member.close();
    }
  });

  test("공지 작성 검증·중복 제출 방지·공개·수정·삭제", async ({ page }) => {
    const title = `웹QA 공지 ${Date.now()}`;
    const rows = () => sql("SELECT count(*) FROM notices WHERE title LIKE $1||'%'", [title]);
    await uiLogin(page, personas.admin.email);
    await page.goto("/admin/notices/new");
    const save = page.getByRole("button", { name: "저장" });
    const editor = page.locator('[contenteditable="true"]');
    await expect(editor).toBeVisible();
    await page.getByLabel("제목").fill("   ");
    await editor.fill("합성 공지 본문");
    await save.click();
    await expect(page.getByText("제목을 입력해주세요.").first()).toBeVisible();
    expect(await rows()).toBe("0");

    await page.getByLabel("제목").fill(title);
    await editor.fill("합성 공지 본문");
    await page.getByRole("combobox", { name: "상태" }).click();
    await page.getByRole("option", { name: "게시됨" }).click();
    await save.dblclick();
    await page.waitForURL(/\/admin\/notices$/);
    expect(await rows()).toBe("1");

    const id = await sql("SELECT id FROM notices WHERE title=$1", [title]);
    await page.goto(`/notices/${id}`);
    await expect(page.getByRole("heading", { name: title })).toBeVisible();

    await page.goto(`/admin/notices/${id}/edit`);
    await expect(editor).toContainText("합성 공지 본문");
    await page.getByLabel("제목").fill(`${title} 수정`);
    await page
      .getByRole("button", { name: /저장|수정/ })
      .last()
      .click();
    await page.waitForURL(/\/admin\/notices$/);
    const row = page.getByRole("row").filter({ hasText: `${title} 수정` });
    await expect(row).toBeVisible();
    await expect(async () => {
      await row.getByRole("button", { name: "삭제" }).click();
      await expect(page.getByRole("dialog")).toBeVisible({ timeout: 1_000 });
    }).toPass();
    await page.getByRole("dialog").getByRole("button", { name: "삭제" }).click();
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(row).toHaveCount(0);
    expect(await rows()).toBe("0");
    const gone = await page.goto(`/notices/${id}`);
    expect(gone?.status()).toBe(404);
  });

  test("자료실 수업일지 삭제는 취소할 수 있고 확인해야 지워진다", async ({ page }) => {
    const title = `웹QA 수업일지 ${Date.now()}`;
    await sql(
      `INSERT INTO class_logs(id,title,content,class_date,cohort_id,author_id)
       VALUES(gen_random_uuid(),$1,'합성 본문',now(),$2::uuid,$3::uuid)`,
      [title, qaIds.cohortA, personas.admin.id],
    );
    await uiLogin(page, personas.admin.email);
    await page.goto("/admin/resources");
    const row = page.getByRole("row").filter({ hasText: title });
    await expect(row).toBeVisible();
    await expectNoOverflow(page, "관리자 자료실");
    await expect(async () => {
      await row.getByRole("button", { name: "삭제" }).click();
      await expect(page.getByRole("dialog")).toBeVisible({ timeout: 1_000 });
    }).toPass();
    await page.getByRole("dialog").getByRole("button", { name: "취소" }).click();
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: "삭제" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "삭제" }).click();
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(row).toHaveCount(0);
    expect(await sql("SELECT count(*) FROM class_logs WHERE title=$1", [title])).toBe("0");
  });
});

/** 실제 역할 세션으로 첫 화면과 기수 변경 후 가능한 작업을 확인합니다. */
test.describe("자료실 역할별 동선", () => {
  for (const account of ["studentA", "studentB", "unassigned"] as const) {
    test(`${account} 학생은 본인 기수에만 일지를 쓰며 강의 대상은 선택하지 않는다`, async ({
      page,
    }) => {
      await apiLogin(page, personas[account].email);
      await page.goto("/resources");
      const main = page.locator("main");
      const tab = (name: string) => main.getByRole("button", { name, exact: true });
      const assigned = account !== "unassigned";
      await expect(tab(assigned ? "주차별 텍스트" : "강의 자료")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      if (assigned) {
        await expect(
          main.getByRole("link", { name: "강의자료 보기", exact: true }),
        ).toHaveAttribute(
          "href",
          "/resources?category=" + encodeURIComponent("강의 자료") + "#resource-library-heading",
        );
        await expect(main.getByRole("combobox")).toContainText(
          account === "studentA" ? "20기" : "21기",
        );
        await expect(async () => {
          await tab("강의 자료").click();
          await expect(tab("강의 자료")).toHaveAttribute("aria-pressed", "true", { timeout: 500 });
        }).toPass();
      }
      await expect(main.getByRole("table")).toContainText("경로 시험 강의자료");
      await expect(tab("교수용")).toHaveCount(0);
      await expect(main.getByRole("link", { name: "자료 업로드" })).toHaveCount(0);
      await expect(main.getByText("교수용 시험 강의자료")).toHaveCount(0);
      await expect(async () => {
        await tab("주차별 수업일지").click();
        await expect(tab("주차별 수업일지")).toHaveAttribute("aria-pressed", "true", {
          timeout: 500,
        });
      }).toPass();
      const write = main.getByRole("link", { name: "수업일지 작성" });
      await expect(write).toHaveCount(assigned ? 1 : 0);
      if (assigned) {
        await main.getByRole("combobox").click();
        await page.getByRole("option", { name: account === "studentA" ? "21기" : "20기" }).click();
        await expect(write).toHaveCount(0);
      }
    });
  }

  test("교수는 강의자료를 등록하고 대상별 목록을 전환할 수 있다", async ({ page }) => {
    await apiLogin(page, personas.faculty.email);
    await page.goto("/resources");
    const main = page.locator("main");
    await expect(main.getByRole("link", { name: "강의자료 등록" })).toHaveAttribute(
      "href",
      "/resources/class-materials",
    );
    const faculty = main.getByRole("button", { name: "교수용", exact: true });
    await expect(async () => {
      await faculty.click();
      await expect(faculty).toHaveAttribute("aria-pressed", "true", { timeout: 500 });
    }).toPass();
    const list = main.getByRole("table");
    await expect(list).toContainText("교수용 시험 강의자료");
    await main.getByRole("button", { name: "학생용", exact: true }).click();
    await expect(faculty).toHaveAttribute("aria-pressed", "false");
    await expect(list).toContainText("경로 시험 강의자료");
    await expect(list).not.toContainText("교수용 시험 강의자료");
  });
});
