// @vitest-environment node
/** 과거 과제의 학생·교수 열람은 서로 독립적이고 상위 설정에 종속됩니다. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { isArchivePortalEnabled } from "@/features/academics/archive/authorization";

vi.mock("@/lib/academic-admin", () => ({ requireAcademicApprover: vi.fn() }));
afterEach(() => vi.unstubAllEnvs());

describe("과거 과제 역할별 열람", () => {
  it.each([
    [undefined, undefined, false, false],
    ["true", "false", true, false],
    ["false", "true", false, true],
    ["true", "true", true, true],
    ["TRUE", "1", false, false],
  ] as const)("학생 %s, 교수 %s 설정을 구분한다", (student, faculty, mine, review) => {
    vi.stubEnv("ACADEMIC_ENABLED", "true");
    vi.stubEnv("ACADEMIC_ARCHIVE_ENABLED", "true");
    vi.stubEnv("ACADEMIC_ARCHIVE_PORTAL_ENABLED", "true");
    vi.stubEnv("ACADEMIC_ARCHIVE_STUDENT_ENABLED", student);
    vi.stubEnv("ACADEMIC_ARCHIVE_FACULTY_ENABLED", faculty);
    vi.stubEnv("ACADEMIC_FACULTY_REVIEW_ENABLED", "false");
    expect(isArchivePortalEnabled("FACULTY")).toBe(false);
    expect(isArchivePortalEnabled("STUDENT")).toBe(mine);
    vi.stubEnv("ACADEMIC_FACULTY_REVIEW_ENABLED", "true");
    expect(isArchivePortalEnabled("STUDENT")).toBe(mine);
    expect(isArchivePortalEnabled("FACULTY")).toBe(review);
    for (const key of ["ACADEMIC_ENABLED", "ACADEMIC_ARCHIVE_ENABLED"]) {
      vi.stubEnv(key, "false");
      expect(isArchivePortalEnabled("STUDENT")).toBe(false);
      expect(isArchivePortalEnabled("FACULTY")).toBe(false);
      vi.stubEnv(key, "true");
    }
  });
});
