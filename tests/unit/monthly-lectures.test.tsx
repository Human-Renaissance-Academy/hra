/** 합성 공개 일정만 사용해 홈 팝업의 날짜 경계와 재방문 동작을 확인합니다. */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { SerializedScheduleEvent } from "@/features/schedule/public/service";
import { groupLectureDays, isLectureWeek } from "@/app/(public)/_components/lecture-days";
import { MonthlyLectures } from "@/app/(public)/_components/monthly-lectures";
import { toKstDateInput } from "@/lib/date-time";

function lesson(date: string): SerializedScheduleEvent {
  return {
    id: date,
    eventDate: date + "T23:30:00.000Z",
    eventType: "CLASS",
    title: "정기 수업",
    cohort: { id: "a", name: "합성 기수" },
    weekNumber: 1,
    description: "비고 제외",
    sessions: [
      {
        category: "CASE_STUDY",
        content: "기업의 성장",
        subTitle: "현장 사례",
        subDescription: "긴 본문 제외",
        reportCategory: null,
        faculty: { id: "f", name: "가상" },
        order: 0,
      },
    ],
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  sessionStorage.clear();
  localStorage.clear();
});

it("저녁 수업의 날짜를 유지하고 같은 날 강의를 묶되 행사와 상세 비고는 제외한다", () => {
  const sample = lesson("2026-12-31");
  const days = groupLectureDays([
    sample,
    { ...sample, id: "b", sessions: [], title: "두 번째 수업" },
    { ...sample, eventType: "EVENT", title: "행사" },
  ]);
  expect(days).toEqual([
    {
      date: "2026-12-31",
      lectures: [
        {
          time: "23:30",
          title: "정기 수업",
          cohort: "합성 기수",
          sessions: [
            { category: "케이스스터디", topic: "기업의 성장 · 현장 사례", faculty: "가상" },
          ],
        },
        { time: "23:30", title: "두 번째 수업", cohort: "합성 기수", sessions: [] },
      ],
    },
  ]);
  expect(isLectureWeek("2027-01-03", "2026-12-31")).toBe(true);
  expect(isLectureWeek("2027-01-04", "2026-12-31")).toBe(false);
});

function show(date: string, events = [lesson(date)], autoOpen = true) {
  return render(
    <MonthlyLectures today={date} days={groupLectureDays(events)} autoOpen={autoOpen} />,
  );
}

const dialog = () => screen.findByRole("dialog", { name: "이번 달 HRA 강의" });
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

it("한국 시간 연말 자정까지 숨기고 새해 첫 방문에는 다시 연다", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-31T14:59:00Z"));
  show(toKstDateInput(new Date()));
  expect((await dialog()).textContent).toContain("가상 교수님");
  click("오늘 하루 보지 않기");
  await closed();
  cleanup();
  sessionStorage.clear();
  show("2026-12-31");
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  expect(screen.queryByRole("dialog")).toBeNull();
  click("이번 달 강의");
  await dialog();
  vi.setSystemTime(new Date("2026-12-31T15:01:00Z"));
  click("오늘 하루 보지 않기");
  await closed();
  cleanup();
  show(toKstDateInput(new Date()));
  expect((await dialog()).textContent).toContain("2027년 1월");
});

it("지난 강의만 남은 달, 빈 달, 다른 달 직접 링크는 자동으로 열지 않는다", async () => {
  const today = "2027-01-17";
  for (const data of [[lesson("2027-01-16")], [], [lesson(today)]]) {
    show(today, data, data[0]?.id !== today);
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    expect(screen.queryByRole("dialog")).toBeNull();
    click("이번 달 강의");
    const popup = await dialog();
    expect(popup.textContent).toContain(data.length ? "정기 수업" : "공개된 강의가 없습니다");
    cleanup();
  }
});

it("저장소 사용이 차단되어도 닫기와 다시 열기가 작동한다", async () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new DOMException();
  });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException();
  });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-09T01:00:00Z"));
  show("2027-01-09");
  await dialog();
  click("오늘 하루 보지 않기");
  await closed();
  click("이번 달 강의");
  await dialog();
  click("닫기");
  await closed();
});

it("긴 네 세션, 닫기 후 탭 안의 재방문과 전체 일정 초점 이동을 지원한다", async () => {
  const today = "2027-01-12";
  const item = lesson(today);
  const title = "긴강의제목".repeat(35);
  item.sessions = Array.from({ length: 4 }, (_, order) => ({
    ...item.sessions[0],
    order,
    content: title + order,
  }));
  show(today, [item]);
  const popup = await dialog();
  expect(popup.querySelectorAll("li")).toHaveLength(4);
  expect(popup.textContent).toContain(title + 3);
  expect(popup.textContent).toContain("이번 주");
  click("닫기");
  await closed();
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "이번 달 강의" })),
  );
  cleanup();
  show(today);
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  expect(screen.queryByRole("dialog")).toBeNull();
  render(
    <h2 id="hra-calendar" tabIndex={-1}>
      HRA 일정
    </h2>,
  );
  const heading = screen.getByRole("heading");
  heading.scrollIntoView = vi.fn();
  click("이번 달 강의");
  await dialog();
  click("전체 일정 보기");
  await closed();
  await waitFor(() => expect(heading.scrollIntoView).toHaveBeenCalled());
  expect(document.activeElement).toBe(heading);
});
