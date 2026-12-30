/** 수업별 자료는 현재 학적 또는 유효한 수업 전체 담당 지정을 매 요청에 확인합니다. */
import { sql } from "drizzle-orm";

export function materialScopeMode() {
  const value = process.env.CLASS_MATERIAL_SCOPE_ENABLED;
  if (value === undefined || value === "false") return "legacy";
  return value === "true" && process.env.ACADEMIC_ENABLED === "true" ? "active" : "blocked";
}

// 외부 쿼리의 수업 별칭은 se로 통일합니다. 세션 하나의 지정은 수업 전체 권한이 아닙니다.
function assignedFaculty(id: string) {
  if (process.env.ACADEMIC_FACULTY_REVIEW_ENABLED !== "true") return sql`false`;
  return sql`exists (select 1 from public.academic_faculty_account_links l
    join public.academic_class_reviewer_designations d on d.faculty_id = l.faculty_id
    where l.user_id = ${id} and d.schedule_event_id = se.id and d.schedule_session_id is null
      and d.designated_by_user_id <> l.user_id
      and l.valid_from <= now() and (l.valid_to is null or now() < l.valid_to)
      and d.valid_from <= now() and (d.valid_to is null or now() < d.valid_to))`;
}

export function viewerScope(id: string, role: "MEMBER" | "FACULTY") {
  const access =
    role === "FACULTY"
      ? assignedFaculty(id)
      : sql`exists (
    select 1 from public.academic_students s
    join public.cohort_enrollments e on e.student_id = s.id
    where s.user_id = v.id and e.cohort_id = m.cohort_id and v.cohort_id = m.cohort_id
      and e.status = 'ENROLLED' and e.ended_at is null and e.created_at <= now() and e.enrolled_at <= now())`;
  return sql`exists (select 1 from public.class_material_scopes m
    join public.schedule_events se on se.id=m.event_id and se.cohort_id=m.cohort_id
    join public.users v on v.id=${id} and v.role=${role}
    where m.material_id="class_materials"."id" and se.event_type='CLASS' and ${access})`;
}

export function uploadScope(id: string, date: string) {
  return sql`select se.id, se.cohort_id from public.schedule_events se
    join public.users v on v.id=${id}
    where se.event_type='CLASS' and se.cohort_id is not null
    and (se.event_date at time zone 'UTC' at time zone 'Asia/Seoul')::date = ${date}::date
    and (v.role='ADMIN' or (v.role='FACULTY' and ${assignedFaculty(id)}))`;
}
