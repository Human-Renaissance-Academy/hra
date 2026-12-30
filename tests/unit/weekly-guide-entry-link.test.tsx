/**
 * 자료실의 주차별 수업 안내 진입 링크 플래그 회귀 테스트입니다 (#621).
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const qa = vi.hoisted(() => ({ cohort: "a" as string | null }));
vi.mock("@/lib/resource-access", () => ({
  requireSharedResourceReader: async () => ({
    user: { id: "11111111-1111-4111-8111-111111111111", role: "MEMBER" },
  }),
}));
vi.mock("@/features/resources/overview/service", () => ({
  getResourcesOverview: async () => ({
    kind: "ok",
    role: "MEMBER",
    cohorts: [
      { id: "a", name: "20기" },
      { id: "b", name: "21기" },
    ],
    userCohortId: qa.cohort,
    logs: [],
    weeklyTexts: [],
    classMaterials: [],
    guidebooks: [],
    templates: [],
  }),
}));
// 진입 링크와 무관한 클라이언트 컴포넌트는 비워 둡니다.
vi.mock("@/app/(member)/resources/_components/resources-tabs", () => ({
  ResourcesTabs: () => null,
}));
vi.mock("@/app/(member)/resources/_components/resource-portal", () => ({
  ResourcePortal: () => null,
}));

import ResourcesPage from "@/app/(member)/resources/page";

const renderPage = async () => render(await ResourcesPage({ searchParams: Promise.resolve({}) }));
const entryLink = () => screen.queryByRole("link", { name: "20기 주차별 수업 안내" });

afterEach(() => {
  qa.cohort = "a";
  cleanup();
  vi.unstubAllEnvs();
});

describe("자료실의 주차별 수업 안내 진입 링크", () => {
  it("플래그가 정확히 true이면 링크를 보여준다", async () => {
    vi.stubEnv("WEEKLY_GUIDE_ENABLED", "true");
    await renderPage();
    expect(entryLink()?.getAttribute("href")).toBe("/resources/weekly-guide");
  });

  it.each(["b", null])("다른 기수나 미배정 회원 %s에게 링크가 없다", async (id) => {
    vi.stubEnv("WEEKLY_GUIDE_ENABLED", "true");
    qa.cohort = id;
    await renderPage();
    expect(entryLink()).toBeNull();
  });
  it.each([undefined, "", "false", "TRUE", "1", " true"])(
    "플래그가 %j이면 링크를 숨긴다",
    async (value) => {
      vi.stubEnv("WEEKLY_GUIDE_ENABLED", value);
      await renderPage();
      expect(entryLink()).toBeNull();
    },
  );
});
