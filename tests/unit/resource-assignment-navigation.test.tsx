/** 학사포털 첫 화면의 실제 권한 조회와 과제 진입 경로를 함께 검증합니다. */
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ResourcesPage from "@/app/(member)/resources/page";

const qa = vi.hoisted(() => ({
  role: "MEMBER",
  context: vi.fn(),
  next: vi.fn(),
  list: vi.fn(),
  enabled: vi.fn(),
}));
vi.mock("@/lib/resource-access", () => ({
  requireSharedResourceReader: async () => ({ user: { id: "qa", role: qa.role } }),
}));
vi.mock("@/features/resources/overview/service", () => ({
  getResourcesOverview: async () => ({
    kind: "ok",
    role: qa.role,
    cohorts: [],
    userCohortId: null,
    logs: [],
    weeklyTexts: [],
    classMaterials: [],
    guidebooks: [],
    templates: [],
  }),
}));
vi.mock("@/app/(member)/resources/_components/resources-tabs", () => ({
  ResourcesTabs: () => null,
}));
vi.mock("@/features/academics/student-assignments/ui-queries", () => ({
  getMyAcademicUiContext: qa.context,
}));
vi.mock("@/features/academics/student-assignments/queries", () => ({
  getNextPendingAssignment: qa.next,
}));
vi.mock("@/features/academics/assignment-reviews/service", () => ({
  isAssignmentReviewEnabled: qa.enabled,
}));
vi.mock("@/features/academics/staff/web-principal", () => ({
  getWebAcademicPrincipal: async () => ({ role: qa.role, userId: "qa" }),
}));
vi.mock("@/features/academics/faculty-review/service", () => ({
  listReviewableAssignments: qa.list,
}));
vi.mock("@/lib/errors", () => ({ logServerError: vi.fn() }));
const show = async (role: string, view?: string) => {
  qa.role = role;
  return renderToStaticMarkup(await ResourcesPage({ searchParams: Promise.resolve({ view }) }));
};
beforeEach(() => {
  vi.stubEnv("ACADEMIC_ENABLED", "true");
  qa.context.mockResolvedValue({ hasActiveEnrollment: true, serverNow: "2026-12-29T15:01:00Z" });
  qa.next.mockResolvedValue({
    assignmentId: "abc",
    title: "독서 보고서",
    dueAt: "2026-12-30T01:00:00Z",
  });
  qa.list.mockResolvedValue([{ assignmentId: "one", title: "검토 전용 과제명" }]);
  qa.enabled.mockReturnValue(true);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});
it("학적 확인 학생만 과제 목록으로 이동한다", async () => {
  const html = await show("MEMBER");
  expect(html).toContain('href="/member/assignments"');
  expect(html).not.toContain("/member/reviews");
  qa.context.mockResolvedValue({ hasActiveEnrollment: false });
  expect(await show("MEMBER")).not.toContain("/member/assignments");
  expect(qa.list).not.toHaveBeenCalled();
});
it("담당 과제가 있는 교수만 검토 화면으로 이동하고 과제명은 노출하지 않는다", async () => {
  const html = await show("FACULTY");
  expect(html).toContain('href="/member/reviews/one"');
  qa.list.mockResolvedValue([{ assignmentId: "one" }, { assignmentId: "two" }]);
  expect(await show("FACULTY")).toContain('href="/member/reviews"');
  expect(await show("FACULTY")).toContain("담당 과제 2개 검토");
  expect(html).not.toContain("검토 전용 과제명");
  expect(html).not.toContain("/member/assignments");
  qa.list.mockResolvedValue([]);
  expect(await show("FACULTY")).not.toContain("/member/reviews");
});
it("관리자 미리보기와 비활성 기능은 조회하지 않는다", async () => {
  for (const view of ["student", "faculty"])
    expect(await show("ADMIN", view)).not.toMatch(/member\/(assignments|reviews)/);
  qa.enabled.mockReturnValue(false);
  expect(await show("FACULTY")).not.toContain("/member/reviews");
  vi.stubEnv("ACADEMIC_ENABLED", "false");
  expect(await show("MEMBER")).not.toContain("/member/assignments");
  expect(qa.list).not.toHaveBeenCalled();
  expect(qa.context).not.toHaveBeenCalled();
  expect(qa.next).not.toHaveBeenCalled();
});
it("학사 조회 실패에도 강의자료는 이용할 수 있다", async () => {
  qa.list.mockRejectedValue(new Error("QA"));
  const html = await show("FACULTY");
  expect(html).toContain("강의자료 등록");
  expect(html).not.toContain("/member/reviews");
});

it("한국 날짜가 같은 미제출 과제에 오늘 마감과 상세 링크를 보여준다", async () => {
  const html = await show("MEMBER");
  expect(html).toContain("오늘 마감");
  expect(html).toContain("10:00");
  expect(html).toContain('href="/member/assignments/abc"');
  expect(html).toContain("독서 보고서");
  qa.context.mockResolvedValue({ hasActiveEnrollment: true, serverNow: "2026-12-29T14:59:00Z" });
  expect(await show("MEMBER")).not.toContain("오늘 마감");
});
it("미제출 과제가 없거나 조회 실패 시 과제 목록은 계속 열 수 있다", async () => {
  qa.next.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("QA"));
  for (let i = 0; i < 2; i++) {
    const html = await show("MEMBER");
    expect(html).not.toContain("독서 보고서");
    expect(html).toContain('href="/member/assignments"');
  }
});
