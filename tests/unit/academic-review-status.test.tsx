import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ReviewForm } from "@/app/(member)/member/reviews/[assignmentId]/_components/review-forms";

vi.mock("@/features/academics/assignment-reviews/actions", () => ({
  saveReviewAction: async (_state: unknown, form: FormData) =>
    form.get("reason")
      ? { status: "error", message: "수정 실패" }
      : { status: "success", message: "초안 저장 완료" },
  submitReviewAction: vi.fn(),
}));
afterEach(cleanup);

it("제출 후에는 이전 초안 성공 안내만 숨기고 수정 오류는 표시한다", async () => {
  const props = { assignmentId: "a", submissionId: "s", version: 1, body: "합성", gradeLabel: "" };
  const view = render(<ReviewForm {...props} requiresReason={false} />);
  fireEvent.click(screen.getByRole("button", { name: "초안 저장" }));
  expect(await screen.findByText("초안 저장 완료")).toBeTruthy();
  view.rerender(<ReviewForm {...props} version={2} requiresReason />);
  expect(screen.queryByText("초안 저장 완료")).toBeNull();
  fireEvent.change(screen.getByLabelText("수정 사유"), { target: { value: "정정" } });
  fireEvent.click(screen.getByRole("button", { name: "초안 저장" }));
  expect(await screen.findByText("수정 실패")).toBeTruthy();
});
