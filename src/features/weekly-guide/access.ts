/** 별도 공개 플래그와 함께 적용한다. 같은 이름이 둘이면 학생 기수를 추측하지 않는다. */
import { WEEKLY_GUIDE_COHORT_NAME } from "./data";

export function canReadWeeklyGuide(
  role: string,
  cohortId: string | null,
  cohorts: { id: string; name: string }[],
) {
  if (role === "ADMIN" || role === "FACULTY") return true;
  if (role !== "MEMBER" || !cohortId) return false;
  const matches = cohorts.filter((row) => row.name === WEEKLY_GUIDE_COHORT_NAME);
  return matches.length === 1 && matches[0].id === cohortId;
}
