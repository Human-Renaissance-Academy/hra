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
  linked_at: string;
  needs_recheck: boolean;
}

const COLUMNS = sql.raw(`id, source_key, drive_file_id, head_revision_id, md5, sha256, mime_type,
  size_bytes::float8 AS size_bytes, file_name, cohort, class_date::text AS class_date,
  submitted_date::text AS submitted_date, submitted_time, professor, field, assignment_title,
  group_label, unit, submitters, version_status, availability, has_mail_reference, issues,
  content_hash, access_status, source_status, link_status, row_version`);

async function rows<T>(query: SQL): Promise<T[]> {
  const result = await db.execute(query);
  return result.rows as unknown as T[];
}

/** 동기화 비교용 전체 항목. 16~20기 과거 자료 규모를 전제로 합니다. */
export function selectArchiveSnapshot() {
  return rows<StoredArchiveItem>(sql`SELECT ${COLUMNS} FROM public.academic_archive_items`);
}

export function selectArchiveItems(filter: {
  cohort: number | null;
  linkStatus: string | null;
  limit: number;
  offset: number;
}) {
  return rows<ArchiveItemRow>(sql`
    SELECT ${COLUMNS}, unit_confirmed_by IS NOT NULL AS unit_confirmed, registered_at::text AS registered_at
    FROM public.academic_archive_items
    WHERE (${filter.cohort}::integer IS NULL OR cohort = ${filter.cohort}::integer)
      AND (${filter.linkStatus}::text IS NULL OR link_status = ${filter.linkStatus}::text)
    ORDER BY cohort DESC NULLS LAST, class_date DESC NULLS LAST, assignment_title, id
    LIMIT ${filter.limit} OFFSET ${filter.offset}`);
}

export async function selectArchiveItem(id: string) {
  const [item] = await rows<ArchiveItemRow>(sql`
    SELECT ${COLUMNS}, unit_confirmed_by IS NOT NULL AS unit_confirmed, registered_at::text AS registered_at
    FROM public.academic_archive_items WHERE id = ${id}::uuid`);
  return item ?? null;
}

export function selectArchiveLinks(itemId: string) {
  return rows<ArchiveLinkRow>(sql`
    SELECT enrollment_id, linked_at::text AS linked_at, needs_recheck FROM public.academic_archive_links
    WHERE item_id = ${itemId}::uuid AND revoked_at IS NULL ORDER BY linked_at, id`);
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
