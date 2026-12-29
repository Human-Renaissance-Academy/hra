/**
 * 주차별 수업 안내의 공개 플래그·접근 제어·검색 회귀 테스트입니다 (#621).
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), overview: vi.fn() }));

vi.mock("@/features/resources/overview/service", () => ({ getResourcesOverview: mocks.overview }));
vi.mock("@/lib/auth", () => ({ auth: mocks.auth }));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));

import WeeklyGuidePage from "@/app/(member)/resources/weekly-guide/page";

const page = (q?: string) => WeeklyGuidePage({ searchParams: Promise.resolve({ q }) });
const signIn = (role: string, userCohortId: string | null = "a") => {
  mocks.overview.mockResolvedValue({
    kind: "ok",
    role,
    userCohortId,
    cohorts: [
      { id: "a", name: "20기" },
      { id: "b", name: "21기" },
    ],
  });
  mocks.auth.mockResolvedValue({ user: { id: "11111111-1111-4111-8111-111111111111", role } });
};
beforeEach(() => vi.stubEnv("WEEKLY_GUIDE_ENABLED", "true"));
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("주차별 수업 안내 접근", () => {
  it.each([undefined, "", "false", "TRUE", "1"])("플래그가 %s이면 404다", async (value) => {
    vi.stubEnv("WEEKLY_GUIDE_ENABLED", value);
    signIn("MEMBER");
    await expect(page()).rejects.toThrow("NOT_FOUND");
  });

  it("비로그인 사용자는 플래그와 관계없이 로그인으로 이동한다", async () => {
    mocks.auth.mockResolvedValue(null);
    await expect(page()).rejects.toThrow("REDIRECT:/login");
    vi.stubEnv("WEEKLY_GUIDE_ENABLED", "false");
    await expect(page()).rejects.toThrow("REDIRECT:/login");
  });

  it("승인 대기 사용자는 대기 화면으로 이동한다", async () => {
    signIn("PENDING");
    await expect(page()).rejects.toThrow("REDIRECT:/pending");
  });

  it.each(["b", null])("다른 기수나 미배정 회원 %s의 직접 주소 접근을 거부한다", async (id) => {
    signIn("MEMBER", id);
    await expect(page()).rejects.toThrow("NOT_FOUND");
  });
  it("기수명이 중복되거나 계정이 해제되면 열지 않는다", async () => {
    signIn("MEMBER");
    mocks.overview
      .mockResolvedValueOnce({
        kind: "ok",
        role: "MEMBER",
        userCohortId: "a",
        cohorts: [
          { id: "a", name: "20기" },
          { id: "b", name: "20기" },
        ],
      })
      .mockResolvedValueOnce({ kind: "unauthenticated" });
    await expect(page()).rejects.toThrow("NOT_FOUND");
    await expect(page()).rejects.toThrow("NOT_FOUND");
  });
  it.each(["MEMBER", "FACULTY", "ADMIN"])(
    "%s 역할은 32개 주차와 미확정 안내를 본다",
    async (role) => {
      signIn(role);
      const { container } = render(await page());
      expect(container.querySelectorAll("li[id^='week-']")).toHaveLength(32);
      expect(screen.getByRole("heading", { name: "17~24주차: 세부 일정 미확정" })).toBeTruthy();
      expect(container.innerHTML).not.toMatch(/mailto:|tel:|\/api\/|blob\./);
    },
  );

  it("교수명으로 검색하면 해당 주차만 보여준다", async () => {
    signIn("FACULTY");
    const { container } = render(await page("최영선"));
    const ids = [...container.querySelectorAll("li[id^='week-']")].map((item) => item.id);
    expect(ids).toEqual(["week-5", "week-10", "week-14", "week-26", "week-34", "week-39"]);
  });

  it("검색 결과가 없으면 안내하고 미확정 주차 표시는 유지한다", async () => {
    signIn("MEMBER");
    render(await page("없는 검색어"));
    expect(screen.getByRole("status").textContent).toBe("검색 결과가 없습니다.");
    expect(screen.getByRole("heading", { name: "17~24주차: 세부 일정 미확정" })).toBeTruthy();
  });
});
