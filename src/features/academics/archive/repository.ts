/**
 * 아카이브의 PostgreSQL 저장소입니다. 변경은 `scripts/migrate-academic-archive.sql`의 함수 한 번으로 확정합니다
 * (Neon HTTP에는 대화형 트랜잭션이 없습니다). 인가·입력 검증은 application-service의 책임입니다.
 */
import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db";
import type { ArchiveSyncPlan, StoredArchiveItem } from "./sync-planner";

export interface ArchiveItemRow extends StoredArchiveItem {
  unit_confirmed: boolean;
  registered_at: string;
}

export interface ArchiveLinkRow {
  enrollment_id: string;
  student_id: string;
  display_name: string;
  cohort_name: string;
  linked_at: string;
  needs_recheck: boolean;
}

const COLUMNS =
  sql.raw(`id, source_scope, source_key, drive_file_id, head_revision_id, md5, sha256, mime_type,
  size_bytes::float8 AS size_bytes, file_name, cohort, class_date::text AS class_date,
  submitted_date::text AS submitted_date, submitted_time, professor, field, assignment_title,
  group_label, unit, submitters, version_status, availability, has_mail_reference, issues,
  content_hash, access_status, source_status, link_status, row_version`);

async function rows<T>(query: SQL): Promise<T[]> {
  const result = await db.execute(query);
  return result.rows as unknown as T[];
}

/** 동기화 비교용 전체 항목(원본 범위 구분은 planner가 합니다). 16~20기 과거 자료 규모를 전제로 합니다. */
export function selectArchiveSnapshot() {
  return rows<StoredArchiveItem>(sql`SELECT ${COLUMNS} FROM public.academic_archive_items`);
}

export interface ArchiveItemFilter {
  cohort: number | null;
  classDate: string | null;
  field: string | null;
  title: string | null;
  versionStatus: string | null;
  linkStatus: string | null;
  /** 이 학생의 유효한 연결이 있는 항목만(학생별 이력) */
  studentId: string | null;
  limit: number;
  offset: number;
}

export function selectArchiveItems(filter: ArchiveItemFilter) {
  return rows<ArchiveItemRow>(sql`
    SELECT ${COLUMNS}, unit_confirmed_by IS NOT NULL AS unit_confirmed, registered_at::text AS registered_at
    FROM public.academic_archive_items AS i
    WHERE (${filter.cohort}::integer IS NULL OR cohort = ${filter.cohort}::integer)
      AND (${filter.classDate}::date IS NULL OR class_date = ${filter.classDate}::date)
      AND (${filter.field}::text IS NULL OR field = ${filter.field}::text)
      AND (${filter.title}::text IS NULL
        OR position(lower(${filter.title}::text) IN lower(assignment_title)) > 0)
      AND (${filter.versionStatus}::text IS NULL OR version_status = ${filter.versionStatus}::text)
      AND (${filter.linkStatus}::text IS NULL OR link_status = ${filter.linkStatus}::text)
      AND (${filter.studentId}::uuid IS NULL OR EXISTS (
        SELECT 1 FROM public.academic_archive_links l
        JOIN public.cohort_enrollments e ON e.id = l.enrollment_id
        WHERE l.item_id = i.id AND l.revoked_at IS NULL AND e.student_id = ${filter.studentId}::uuid))
    ORDER BY cohort DESC NULLS LAST, class_date DESC NULLS LAST, assignment_title, id
    LIMIT ${filter.limit} OFFSET ${filter.offset}`);
}

export interface ArchivePortalFilter {
  cohort: number | null;
  classDate: string | null;
  field: string | null;
  title: string | null;
  versionStatus: string | null;
  limit: number;
  offset: number;
}

/** 지금 이 계정이 열람할 수 있는 항목 ID. 판정 규칙은 SQL 함수에만 둡니다. */
function visibleItems(audience: "STUDENT" | "FACULTY", userId: string) {
  return audience === "STUDENT"
    ? sql`SELECT public.list_academic_archive_student_items(${userId}::uuid)`
    : sql`SELECT public.list_academic_archive_faculty_items(${userId}::uuid)`;
}

export function selectPortalItems(
  audience: "STUDENT" | "FACULTY",
  userId: string,
  filter: ArchivePortalFilter,
) {
  return rows<ArchiveItemRow>(sql`
    SELECT ${COLUMNS}, unit_confirmed_by IS NOT NULL AS unit_confirmed, registered_at::text AS registered_at
    FROM public.academic_archive_items
    WHERE id IN (${visibleItems(audience, userId)})
      AND (${filter.cohort}::integer IS NULL OR cohort = ${filter.cohort}::integer)
      AND (${filter.classDate}::date IS NULL OR class_date = ${filter.classDate}::date)
      AND (${filter.field}::text IS NULL OR field = ${filter.field}::text)
      AND (${filter.title}::text IS NULL
        OR position(lower(${filter.title}::text) IN lower(assignment_title)) > 0)
      AND (${filter.versionStatus}::text IS NULL OR version_status = ${filter.versionStatus}::text)
    ORDER BY cohort DESC NULLS LAST, class_date DESC NULLS LAST, assignment_title, id
    LIMIT ${filter.limit} OFFSET ${filter.offset}`);
}

/** 선택지도 본인이 볼 수 있는 항목에서만 만듭니다. */
export function selectPortalOptions(audience: "STUDENT" | "FACULTY", userId: string) {
  return rows<{ cohort: number | null; field: string }>(sql`
    SELECT DISTINCT cohort, field FROM public.academic_archive_items
    WHERE id IN (${visibleItems(audience, userId)})`);
}

export async function selectPortalItem(
  audience: "STUDENT" | "FACULTY",
  userId: string,
  id: string,
) {
  const [item] = await rows<ArchiveItemRow>(sql`
    SELECT ${COLUMNS} FROM public.academic_archive_items
    WHERE id = ${id}::uuid AND id IN (${visibleItems(audience, userId)})`);
  return item ?? null;
}

export async function insertPortalDownload(
  audience: "STUDENT" | "FACULTY",
  userId: string,
  correlationId: string,
  itemId: string,
  result: "AUTHORIZED" | "NOT_DOWNLOADABLE" | "FAILED",
) {
  await rows(sql`SELECT public.log_academic_archive_portal_download(${userId}::uuid,
    ${audience}::text, ${correlationId}::uuid, ${itemId}::uuid, ${result}::text)`);
}

export interface ArchiveFacultyRow {
  faculty_id: string;
  name: string;
}

export function selectArchiveFacultyGrants(itemId: string) {
  return rows<
    ArchiveFacultyRow & {
      needs_recheck: boolean;
      linked: boolean;
      review_target: string;
      assignment_title: string | null;
    }
  >(sql`
    SELECT g.faculty_id, f.name, g.needs_recheck, g.review_target, m.assignment_title, m.target IS NOT NULL AS linked
    FROM public.academic_archive_faculty_grants g
    LEFT JOIN LATERAL public.list_academic_archive_grantable_faculty(g.item_id) m
      ON m.faculty_id=g.faculty_id AND m.target=g.review_target
    JOIN public.faculty f ON f.id = g.faculty_id
    WHERE g.item_id = ${itemId}::uuid AND g.revoked_at IS NULL ORDER BY g.granted_at, g.id`);
}

export function selectGrantableFaculty(itemId: string) {
  return rows<ArchiveFacultyRow & { target: string; assignment_title: string }>(sql`
    SELECT f.id AS faculty_id, f.name, m.target, m.assignment_title
    FROM public.list_academic_archive_grantable_faculty(${itemId}::uuid) m
    JOIN public.faculty f ON f.id = m.faculty_id
    ORDER BY f.name, f.id, m.assignment_title, m.target`);
}

export async function saveArchiveFacultyGrant(
  actorId: string,
  correlationId: string,
  itemId: string,
  facultyId: string,
  granted: boolean,
  expectedVersion: number,
  target: string | null,
) {
  await rows(sql`SELECT public.set_academic_archive_faculty_grant(${actorId}::uuid,
    ${correlationId}::uuid, ${itemId}::uuid, ${facultyId}::uuid, ${granted}::boolean,
    ${expectedVersion}::integer, ${target}::text)`);
}

export function selectArchiveCohorts() {
  return rows<{ cohort: number }>(sql`
    SELECT DISTINCT cohort FROM public.academic_archive_items
    WHERE cohort IS NOT NULL ORDER BY cohort DESC`);
}

export function selectArchiveFields() {
  return rows<{ field: string }>(sql`
    SELECT DISTINCT field FROM public.academic_archive_items WHERE field <> '' ORDER BY field`);
}

/** 연결 이력이 있는 학생만 이력 조회 대상으로 보여 줍니다. */
export function selectArchiveStudents() {
  return rows<{ student_id: string; display_name: string }>(sql`
    SELECT DISTINCT s.id AS student_id, s.display_name FROM public.academic_archive_links l
    JOIN public.cohort_enrollments e ON e.id = l.enrollment_id
    JOIN public.academic_students s ON s.id = e.student_id
    WHERE l.revoked_at IS NULL ORDER BY s.display_name, s.id`);
}

export interface ArchiveEnrollmentRow {
  enrollment_id: string;
  student_id: string;
  display_name: string;
  cohort_name: string;
}

/** 연결 후보는 같은 기수의 학적 전부입니다. 제출자 표기와의 유사도로 고르거나 정렬하지 않습니다. */
export function selectArchiveEnrollments(cohort: number) {
  return rows<ArchiveEnrollmentRow>(sql`
    SELECT e.id AS enrollment_id, s.id AS student_id, s.display_name, c.name AS cohort_name
    FROM public.cohort_enrollments e
    JOIN public.cohorts c ON c.id = e.cohort_id
    JOIN public.academic_students s ON s.id = e.student_id
    WHERE c.name ~ ('^\\s*' || ${cohort}::integer || '\\s*기')
    ORDER BY s.display_name, s.id`);
}

/** 같은 과제·조·제출자 표기의 다른 파일(이전 버전 ↔ 최종본). 자동 병합은 하지 않습니다. */
export function selectArchiveVersions(itemId: string) {
  return rows<ArchiveItemRow>(sql`
    SELECT ${COLUMNS}, unit_confirmed_by IS NOT NULL AS unit_confirmed, registered_at::text AS registered_at
    FROM public.academic_archive_items AS i
    WHERE id <> ${itemId}::uuid AND EXISTS (
      SELECT 1 FROM public.academic_archive_items AS o WHERE o.id = ${itemId}::uuid
        AND o.cohort IS NOT DISTINCT FROM i.cohort AND o.class_date IS NOT DISTINCT FROM i.class_date
        AND o.assignment_title = i.assignment_title AND o.group_label = i.group_label
        AND o.submitters = i.submitters)
    ORDER BY submitted_date DESC NULLS LAST, submitted_time DESC NULLS LAST, id`);
}

export async function selectArchiveItem(id: string) {
  const [item] = await rows<ArchiveItemRow>(sql`
    SELECT ${COLUMNS}, unit_confirmed_by IS NOT NULL AS unit_confirmed, registered_at::text AS registered_at
    FROM public.academic_archive_items WHERE id = ${id}::uuid`);
  return item ?? null;
}

export function selectArchiveLinks(itemId: string) {
  return rows<ArchiveLinkRow>(sql`
    SELECT l.enrollment_id, l.linked_at::text AS linked_at, l.needs_recheck, s.id AS student_id,
      s.display_name, c.name AS cohort_name
    FROM public.academic_archive_links l
    JOIN public.cohort_enrollments e ON e.id = l.enrollment_id
    JOIN public.cohorts c ON c.id = e.cohort_id
    JOIN public.academic_students s ON s.id = e.student_id
    WHERE l.item_id = ${itemId}::uuid AND l.revoked_at IS NULL ORDER BY l.linked_at, l.id`);
}

export async function applyArchivePlan(
  actorId: string,
  correlationId: string,
  plan: Pick<ArchiveSyncPlan, "inserts" | "updates">,
) {
  const [row] = await rows<{ result: { inserted: number; updated: number } }>(sql`
    SELECT public.apply_academic_archive_sync(${actorId}::uuid, ${correlationId}::uuid,
      ${JSON.stringify({ inserts: plan.inserts, updates: plan.updates })}::jsonb) AS result`);
  return row.result;
}

export async function saveArchiveLink(
  actorId: string,
  correlationId: string,
  itemId: string,
  enrollmentId: string,
  linked: boolean,
  expectedVersion: number,
) {
  await rows(sql`SELECT public.set_academic_archive_link(${actorId}::uuid, ${correlationId}::uuid,
    ${itemId}::uuid, ${enrollmentId}::uuid, ${linked}::boolean,
    ${expectedVersion}::integer)`);
}

export async function saveArchiveUnit(
  actorId: string,
  correlationId: string,
  itemId: string,
  unit: string,
  expectedVersion: number,
) {
  await rows(sql`SELECT public.confirm_academic_archive_unit(${actorId}::uuid, ${correlationId}::uuid,
    ${itemId}::uuid, ${unit}::text,
    ${expectedVersion}::integer)`);
}

export async function insertArchiveAccess(
  actorId: string,
  correlationId: string,
  itemId: string,
  action: "VIEW" | "DOWNLOAD",
  result: string,
) {
  await rows(sql`SELECT public.log_academic_archive_access(${actorId}::uuid, ${correlationId}::uuid,
    ${itemId}::uuid, ${action}::text, ${result}::text)`);
}
