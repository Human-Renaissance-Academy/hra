/** 내 과제 목록의 공개 표시와 페이지 이동을 서버 렌더링으로 확인합니다. */
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Page from "@/app/(member)/member/assignments/page";
import { listMyFeedbackAssignmentIds } from "@/features/academics/assignment-reviews/service";

const mocks = vi.hoisted(() => ({
  lookup: vi.fn(),
  list: vi.fn(),
  principal: vi.fn(),
  log: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/api-v1-principal", () => ({ freshMobilePrincipalIdentity: vi.fn() }));
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/errors", () => ({ logServerError: mocks.log }));
vi.mock("@/features/academics/staff/web-principal", () => ({
  getWebAcademicPrincipal: mocks.principal,
}));
vi.mock("@/features/academics/student-assignments/queries", () => ({
  getMyAssignments: mocks.list,
}));
vi.mock("@/features/academics/student-assignments/ui-queries", () => ({
  getMyAcademicUiContext: async () => ({ hasActiveEnrollment: true, serverNow: "2026-01-01" }),
}));
vi.mock("@/features/academics/assignment-reviews/repository", () => ({
  selectFeedbackAssignmentIds: mocks.lookup,
}));
const id = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
const member = { userId: "33333333-3333-4333-8333-333333333333", role: "MEMBER" };
const item = {
  assignmentId: id,
  targetId: id,
  title: "과제 A",
  dueAt: "2026-05-01T00:00:00Z",
  submission: { submittedAt: "2026-04-01T00:00:00Z" },
};
const items = [
  item,
  { ...item, title: "과제 B", assignmentId: other, targetId: other, submission: null },
];
async function render(page = "1") {
  return renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ page }) }));
}
beforeEach(() => {
  vi.stubEnv("ACADEMIC_ENABLED", "true");
  vi.stubEnv("ACADEMIC_FACULTY_REVIEW_ENABLED", "true");
  vi.stubEnv("ACADEMIC_ASSIGNMENT_REVIEW_ENABLED", "true");
  mocks.principal.mockResolvedValue(member);
  mocks.list.mockResolvedValue({ items, hasNextPage: false });
  mocks.lookup.mockResolvedValue([{ assignment_id: id }]);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});
it("제출한 과제만 일괄 조회하고 공개 배지를 해당 항목에만 표시한다", async () => {
  const html = await render();
  expect(mocks.lookup).toHaveBeenCalledExactlyOnceWith(member.userId, [id]);
  expect(html.split("</li>")[0]).toContain("피드백 공개됨");
  expect(html.match(/피드백 공개됨/g)).toHaveLength(1);
  expect(html).not.toContain("내 과제 페이지");
});
it("조회 실패에도 목록을 유지하고 비공개 또는 목록 밖 결과에는 표시하지 않는다", async () => {
  mocks.lookup
    .mockRejectedValueOnce(new Error("비공개 오류"))
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([{ assignment_id: other }]);
  for (let i = 0; i < 3; i++) {
    const html = await render();
    expect(html).toContain("과제 A");
    expect(html).not.toContain("피드백 공개됨");
    expect(html).not.toContain("비공개 오류");
  }
  expect(mocks.log).toHaveBeenCalledTimes(1);
});
it("비회원·잘못된 ID·크기 초과·기능 꺼짐에서는 조회하지 않는다", async () => {
  for (const actor of [null, { ...member, role: "FACULTY" }, { ...member, role: "PENDING" }]) {
    expect(await listMyFeedbackAssignmentIds(actor, [id])).toEqual(new Set());
  }
  for (const ids of [[], ["bad"], Array(51).fill(id)])
    expect(await listMyFeedbackAssignmentIds(member, ids)).toEqual(new Set());
  vi.stubEnv("ACADEMIC_ASSIGNMENT_REVIEW_ENABLED", "false");
  expect(await render()).not.toContain("피드백 공개됨");
  expect(mocks.lookup).not.toHaveBeenCalled();
});
it("빈 목록은 페이지 번호를 숨기고 첫 페이지와 마지막 페이지의 이동은 유지한다", async () => {
  mocks.list
    .mockResolvedValueOnce({ items: [], hasNextPage: false })
    .mockResolvedValueOnce({ items, hasNextPage: true });
  expect(await render()).not.toContain("내 과제 페이지");
  expect(mocks.lookup).not.toHaveBeenCalled();
  expect(await render()).toContain('href="?page=2"');
  expect(await render("2")).toContain('href="?page=1"');
});
