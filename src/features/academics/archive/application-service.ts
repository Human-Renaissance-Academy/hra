/**
 * 화면·Server Action·다운로드 경로가 쓰는 아카이브 Application Service입니다.
 * 모든 함수는 호출마다 플래그와 지정 승인자 세션을 확인합니다. 호출자가 주체를 넘기지 않습니다.
 * `source` 인자는 서버 코드의 구성값이며 클라이언트 입력을 전달하면 안 됩니다.
 */
import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod/v4";
import {
  ArchiveServiceError,
  isArchivePortalEnabled,
  requireArchiveApprover,
} from "./authorization";
import type { ArchiveIssue, ArchiveSubmitter } from "./contracts";
import { normalizeArchiveRows } from "./metadata-normalizer";
import { getConfiguredArchiveSource, type ArchiveSource } from "./provider-config";
import * as repository from "./repository";
import {
  planArchiveSync,
  type ArchivePlanEntry,
  type ArchiveSyncPlan,
  type StoredArchiveItem,
} from "./sync-planner";

export { ArchiveServiceError, isArchiveEnabled } from "./authorization";
export type { ArchiveSource } from "./provider-config";

/** 운영자가 정리했다고 알린 아카이브의 기수. 원본에서 확인하지 못한 기수를 화면에 알리는 데만 씁니다. */
const EXPECTED_COHORTS = [16, 17, 18, 19, 20];

/** 화면용 계획. 출처 키·원본 범위·파일 해시는 담지 않습니다(planHash는 반영 대조에 필요한 식별값). */
export type ArchiveSyncPreview = Pick<ArchiveSyncPlan, "summary" | "planHash"> & {
  entries: Omit<ArchivePlanEntry, "sourceKey">[];
  /** covered는 이번 원본에서 읽은 기수뿐입니다. unverified는 자료가 없다는 뜻이 아닙니다. */
  cohorts: { covered: number[]; unverified: number[] };
  /** 다른 원본에서 온 저장 항목 수. 이번 동기화는 바꾸지 않습니다. */
  otherSourceItems: number;
  writes: { inserts: number; updates: number };
  /** 지금 이 계획을 반영할 수 있는지(합성 환경 또는 서버 설정의 검토 해시 일치) */
  applyAllowed: boolean;
};

/** 목록·상세 DTO. Drive 파일 ID·URL·해시는 내보내지 않습니다. */
export interface ArchiveItemSummary {
  id: string;
  cohort: number | null;
  classDate: string | null;
  submittedDate: string | null;
  submittedTime: string | null;
  professor: string;
  field: string;
  assignmentTitle: string;
  groupLabel: string;
  unit: StoredArchiveItem["unit"];
  unitConfirmed: boolean;
  versionStatus: StoredArchiveItem["version_status"];
  availability: StoredArchiveItem["availability"];
  accessStatus: StoredArchiveItem["access_status"];
  sourceStatus: StoredArchiveItem["source_status"];
  linkStatus: StoredArchiveItem["link_status"];
  fileName: string;
  mimeType: string | null;
  sizeBytes: number | null;
  registeredAt: string;
  /** 연결·단위 확인 때 expectedVersion으로 그대로 돌려줍니다. */
  rowVersion: number;
}
export type ArchiveItemDetail = ArchiveItemSummary & {
  submitters: ArchiveSubmitter[];
  issues: ArchiveIssue[];
  links: ArchiveLinkDetail[];
  /** 같은 과제·제출자의 다른 버전 */
  versions: ArchiveItemSummary[];
  /** 같은 기수의 연결 후보. 자동 선택·유사도 정렬을 하지 않습니다. */
  candidates: ArchiveEnrollmentOption[];
  /** 교수 열람 허용 관리. 학생·교수 열람 플래그가 꺼져 있으면 null입니다. */
  faculty: ArchiveFacultyAccess | null;
};

export interface ArchiveFacultyAccess {
  grants: {
    facultyId: string;
    name: string;
    needsRecheck: boolean;
    assignmentTitle: string | null;
    linked: boolean;
    target: string;
  }[];
  /** 지금 유효한 계정 연결이 있고 아직 허용하지 않은 교수 */
  candidates: { facultyId: string; name: string; target: string; assignmentTitle: string }[];
}

export interface ArchiveEnrollmentOption {
  enrollmentId: string;
  studentId: string;
  displayName: string;
  cohortName: string;
}
export type ArchiveLinkDetail = ArchiveEnrollmentOption & {
  linkedAt: string;
  needsRecheck: boolean;
};

/** 서버 전용. 다운로드 서비스가 공급자를 다시 확인할 때 쓰며 응답에 담으면 안 됩니다. */
export interface ArchiveDownloadGrant {
  /** 응답 시작 뒤의 실패 감사에 씁니다. 그때는 요청 세션을 다시 읽을 수 없습니다. */
  actorId: string;
  correlationId: string;
  itemId: string;
  driveFileId: string;
  /** 동기화 때 저장한 원본 버전. 공급자가 현재 파일·전송 내용과 대조합니다. */
  expected: { md5: string | null; sha256: string | null; headRevisionId: string | null };
  fileName: string;
  mimeType: string | null;
  sizeBytes: number | null;
}

const uuid = z.uuid();
const version = z.number().int().min(1);
const listInput = z.object({
  cohort: z.number().int().min(0).max(999).nullish(),
  linkStatus: z.enum(["UNLINKED", "LINKED", "RECHECK"]).nullish(),
  classDate: z.iso.date().nullish(),
  field: z.string().max(200).nullish(),
  title: z.string().max(200).nullish(),
  versionStatus: z.enum(["FINAL", "PREVIOUS", "UNKNOWN"]).nullish(),
  studentId: z.uuid().nullish(),
  limit: z.number().int().min(1).max(200).default(100),
  offset: z.number().int().min(0).default(0),
});

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new ArchiveServiceError("INVALID_INPUT");
  return result.data;
}

/** SQL 함수의 고정 예외만 코드로 바꿉니다. 원문 오류는 밖으로 내보내지 않습니다. */
const DATABASE_ERRORS = new Map([
  ["archive_forbidden", "FORBIDDEN"],
  ["archive_not_found", "NOT_FOUND"],
  ["archive_cohort_mismatch", "COHORT_MISMATCH"],
  ["archive_individual_conflict", "INDIVIDUAL_CONFLICT"],
  ["archive_plan_stale", "PLAN_STALE"],
  ["archive_item_stale", "ITEM_STALE"],
  ["archive_invalid_unit", "INVALID_INPUT"],
  ["archive_faculty_unlinked", "FACULTY_UNLINKED"],
  ["archive_not_grantable", "NOT_GRANTABLE"],
] as const);

export async function database<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    let current: unknown = error;
    for (let depth = 0; depth < 5 && typeof current === "object" && current; depth += 1) {
      const { code, message, cause } = current as {
        code?: unknown;
        message?: unknown;
        cause?: unknown;
      };
      if (code === "P0001") {
        const known = DATABASE_ERRORS.get(message as never);
        if (known) throw new ArchiveServiceError(known);
      }
      // 검토 뒤 다른 반영이 먼저 끝난 경우입니다.
      if (code === "23505") throw new ArchiveServiceError("PLAN_STALE");
      current = cause;
    }
    throw new ArchiveServiceError("FAILED");
  }
}

async function buildPlan(source: ArchiveSource) {
  // 원본을 전부 읽지 못하면 계획 자체를 만들지 않습니다(부분 결과로 누락 처리하지 않음).
  const rows = await source.provider.readRows();
  const listing = await source.provider.listFiles();
  const existing = await database(() => repository.selectArchiveSnapshot());
  const records = normalizeArchiveRows(rows, listing.files);
  // 폴더 공유를 해제하면 목록은 오류 없이 빌 수 있습니다. 빈 원본을 삭제·철회로 기록하지 않습니다.
  const stored = existing.filter((item) => item.source_scope === source.scope);
  const filesUnseen =
    listing.files.length === 0 &&
    [...records.map((r) => r.driveFileId), ...stored.map((item) => item.drive_file_id)].some(
      Boolean,
    );
  if (filesUnseen || (records.length === 0 && stored.length > 0)) {
    throw new ArchiveServiceError("SOURCE_EMPTY");
  }
  const covered = [
    ...new Set(records.flatMap((record) => (record.cohort === null ? [] : [record.cohort]))),
  ].sort((a, b) => a - b);
  return {
    plan: planArchiveSync({ records, files: listing.files, existing, scope: source.scope }),
    cohorts: {
      covered,
      unverified: EXPECTED_COHORTS.filter((cohort) => !covered.includes(cohort)),
    },
    otherSourceItems: existing.filter((item) => item.source_scope !== source.scope).length,
  };
}

/** dry-run: DB 쓰기 0건(감사 기록 포함). */
export async function previewArchiveSync(source?: ArchiveSource): Promise<ArchiveSyncPreview> {
  await requireArchiveApprover();
  const selected = source ?? getConfiguredArchiveSource();
  const { plan, cohorts, otherSourceItems } = await buildPlan(selected);
  const { inserts, updates, entries, summary, planHash } = plan;
  return {
    cohorts,
    otherSourceItems,
    applyAllowed: isApplyAllowed(selected, planHash),
    entries: entries.map(({ itemId, rowNumber, categories, issues }) => ({
      itemId,
      rowNumber,
      categories,
      issues,
    })),
    summary,
    planHash,
    writes: { inserts: inserts.length, updates: updates.length },
  };
}

/**
 * 합성 원본은 운영이 아닌 실행에서만 바로 반영합니다. 그 밖에는 반영 스위치와
 * 검토를 마친 계획 해시가 서버 설정에 모두 있어야 합니다.
 */
function isApplyAllowed(source: ArchiveSource, planHash: string) {
  const synthetic =
    source.synthetic &&
    process.env.NODE_ENV !== "production" &&
    process.env.VERCEL_ENV !== "production";
  const reviewed =
    process.env.ACADEMIC_ARCHIVE_APPLY_ENABLED === "true" &&
    process.env.ACADEMIC_ARCHIVE_APPROVED_PLAN_HASH === planHash;
  return synthetic || reviewed;
}

/** 승인자가 본 dry-run의 planHash를 받아, 같은 계획일 때만 한 트랜잭션으로 반영합니다. */
export async function applyArchiveSync(input: { planHash: string }, source?: ArchiveSource) {
  const actorId = await requireArchiveApprover();
  const { planHash } = parse(z.object({ planHash: z.string().regex(/^[0-9a-f]{64}$/) }), input);
  const selected = source ?? getConfiguredArchiveSource();
  if (!isApplyAllowed(selected, planHash)) throw new ArchiveServiceError("APPLY_NOT_ALLOWED");
  const { plan } = await buildPlan(selected);
  if (plan.planHash !== planHash) throw new ArchiveServiceError("PLAN_STALE");
  return database(() => repository.applyArchivePlan(actorId, randomUUID(), plan));
}

function summary(row: repository.ArchiveItemRow): ArchiveItemSummary {
  return {
    id: row.id,
    cohort: row.cohort,
    classDate: row.class_date,
    submittedDate: row.submitted_date,
    submittedTime: row.submitted_time,
    professor: row.professor,
    field: row.field,
    assignmentTitle: row.assignment_title,
    groupLabel: row.group_label,
    unit: row.unit,
    unitConfirmed: row.unit_confirmed,
    versionStatus: row.version_status,
    availability: row.availability,
    accessStatus: row.access_status,
    sourceStatus: row.source_status,
    linkStatus: row.link_status,
    fileName: row.file_name,
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes,
    registeredAt: row.registered_at,
    rowVersion: row.row_version,
  };
}

export async function listArchiveItems(
  filter: z.input<typeof listInput> = {},
): Promise<ArchiveItemSummary[]> {
  await requireArchiveApprover();
  const input = parse(listInput, filter);
  const rows = await database(() =>
    repository.selectArchiveItems({
      cohort: input.cohort ?? null,
      classDate: input.classDate || null,
      field: input.field || null,
      title: input.title?.trim() || null,
      versionStatus: input.versionStatus ?? null,
      linkStatus: input.linkStatus ?? null,
      studentId: input.studentId ?? null,
      limit: input.limit,
      offset: input.offset,
    }),
  );
  return rows.map(summary);
}

/** 목록 필터의 선택지. 저장된 아카이브에 실제로 있는 값만 돌려줍니다. */
export async function getArchiveFilterOptions() {
  await requireArchiveApprover();
  const [cohorts, fields, students] = await database(() =>
    Promise.all([
      repository.selectArchiveCohorts(),
      repository.selectArchiveFields(),
      repository.selectArchiveStudents(),
    ]),
  );
  return {
    cohorts: cohorts.map((row) => row.cohort),
    fields: fields.map((row) => row.field),
    students: students.map((row) => ({ id: row.student_id, displayName: row.display_name })),
  };
}

function enrollmentOption(row: repository.ArchiveEnrollmentRow): ArchiveEnrollmentOption {
  return {
    enrollmentId: row.enrollment_id,
    studentId: row.student_id,
    displayName: row.display_name,
    cohortName: row.cohort_name,
  };
}

async function loadItem(itemId: string) {
  const id = parse(uuid, itemId);
  const item = await database(() => repository.selectArchiveItem(id));
  if (!item) throw new ArchiveServiceError("NOT_FOUND");
  return item;
}

async function facultyAccess(itemId: string): Promise<ArchiveFacultyAccess | null> {
  const [grants, faculty] = await database(() =>
    Promise.all([
      repository.selectArchiveFacultyGrants(itemId),
      isArchivePortalEnabled("FACULTY") ? repository.selectGrantableFaculty(itemId) : [],
    ]),
  );
  if (!isArchivePortalEnabled("FACULTY") && grants.length === 0) return null;
  const granted = new Set(grants.map((row) => row.faculty_id));
  return {
    grants: grants.map((row) => ({
      facultyId: row.faculty_id,
      name: row.name,
      needsRecheck: row.needs_recheck,
      linked: row.linked && isArchivePortalEnabled("FACULTY"),
      target: row.review_target,
      assignmentTitle: row.assignment_title,
    })),
    candidates: faculty
      .filter((row) => !granted.has(row.faculty_id))
      .map((row) => ({
        facultyId: row.faculty_id,
        name: row.name,
        target: row.target,
        assignmentTitle: row.assignment_title,
      })),
  };
}

/** 제출자 표기를 보여 주는 상세 조회는 감사에 남깁니다. */
export async function getArchiveItem(itemId: string): Promise<ArchiveItemDetail> {
  const actorId = await requireArchiveApprover();
  const item = await loadItem(itemId);
  await database(() =>
    repository.insertArchiveAccess(actorId, randomUUID(), item.id, "VIEW", "OK"),
  );
  const [links, versions, candidates] = await database(() =>
    Promise.all([
      repository.selectArchiveLinks(item.id),
      repository.selectArchiveVersions(item.id),
      item.cohort === null ? [] : repository.selectArchiveEnrollments(item.cohort),
    ]),
  );
  return {
    ...summary(item),
    faculty: await facultyAccess(item.id),
    submitters: item.submitters,
    issues: item.issues,
    links: links.map((link) => ({
      ...enrollmentOption(link),
      linkedAt: link.linked_at,
      needsRecheck: link.needs_recheck,
    })),
    versions: versions.map(summary),
    candidates: candidates.map(enrollmentOption),
  };
}

export interface ArchiveLinkInput {
  itemId: string;
  enrollmentId: string;
  /** 승인자가 화면에서 본 항목의 rowVersion. 그 뒤에 바뀌었으면 ITEM_STALE입니다. */
  expectedVersion: number;
}

async function setLink(input: ArchiveLinkInput, linked: boolean) {
  const actorId = await requireArchiveApprover();
  const { itemId, enrollmentId, expectedVersion } = parse(
    z.object({ itemId: uuid, enrollmentId: uuid, expectedVersion: version }),
    input,
  );
  await database(() =>
    repository.saveArchiveLink(
      actorId,
      randomUUID(),
      itemId,
      enrollmentId,
      linked,
      expectedVersion,
    ),
  );
}

/**
 * 승인자가 직접 고른 학적만 연결합니다. 조 항목의 연결은 그 학생 한 명에게만 적용됩니다.
 * RECHECK 항목은 연결마다 다시 호출해 확인(또는 해제)해야 LINKED가 됩니다.
 */
export function linkArchiveItem(input: ArchiveLinkInput) {
  return setLink(input, true);
}

export function unlinkArchiveItem(input: ArchiveLinkInput) {
  return setLink(input, false);
}

/** 승인자가 고른 교수에게만 항목 하나의 열람을 허용·철회합니다. 시트의 교수명은 쓰지 않습니다. */
export async function setArchiveFacultyGrant(input: {
  itemId: string;
  facultyId: string;
  granted: boolean;
  target?: string;
  expectedVersion: number;
}) {
  const actorId = await requireArchiveApprover();
  if (input.granted !== false && !isArchivePortalEnabled("FACULTY"))
    throw new ArchiveServiceError("DISABLED");
  const { itemId, facultyId, granted, expectedVersion, target } = parse(
    z.object({
      itemId: uuid,
      facultyId: uuid,
      granted: z.boolean(),
      target: z.string().max(110).optional(),
      expectedVersion: version,
    }),
    input,
  );
  await database(() =>
    repository.saveArchiveFacultyGrant(
      actorId,
      randomUUID(),
      itemId,
      facultyId,
      granted,
      expectedVersion,
      target ?? null,
    ),
  );
}

export async function confirmArchiveUnit(input: {
  itemId: string;
  unit: "INDIVIDUAL" | "GROUP";
  expectedVersion: number;
}) {
  const actorId = await requireArchiveApprover();
  const { itemId, unit, expectedVersion } = parse(
    z.object({ itemId: uuid, unit: z.enum(["INDIVIDUAL", "GROUP"]), expectedVersion: version }),
    input,
  );
  await database(() =>
    repository.saveArchiveUnit(actorId, randomUUID(), itemId, unit, expectedVersion),
  );
}

/**
 * 다운로드 전 객체 인가와 감사. 호출자는 이어서 공급자의 openFile(expected 대조)로 재확인하고
 * 실패하면 recordArchiveDownloadFailure를 남깁니다.
 */
export async function authorizeArchiveDownload(itemId: string): Promise<ArchiveDownloadGrant> {
  const actorId = await requireArchiveApprover();
  const item = await loadItem(itemId);
  const correlationId = randomUUID();
  const downloadable =
    item.drive_file_id !== null &&
    item.access_status === "ACCESSIBLE" &&
    item.source_status === "PRESENT";
  await database(() =>
    repository.insertArchiveAccess(
      actorId,
      correlationId,
      item.id,
      "DOWNLOAD",
      downloadable ? "AUTHORIZED" : "NOT_DOWNLOADABLE",
    ),
  );
  if (!downloadable) throw new ArchiveServiceError("NOT_DOWNLOADABLE");
  return {
    actorId,
    correlationId,
    itemId: item.id,
    driveFileId: item.drive_file_id!,
    expected: { md5: item.md5, sha256: item.sha256, headRevisionId: item.head_revision_id },
    fileName: item.file_name,
    mimeType: item.mime_type,
    sizeBytes: item.size_bytes,
  };
}

/** grant는 인가를 통과한 서버 내부 값이며, DB 함수가 계정 상태를 다시 확인합니다. */
export async function recordArchiveDownloadFailure(
  grant: Pick<ArchiveDownloadGrant, "actorId" | "itemId" | "correlationId">,
) {
  await database(() =>
    repository.insertArchiveAccess(
      grant.actorId,
      grant.correlationId,
      grant.itemId,
      "DOWNLOAD",
      "FAILED",
    ),
  );
}
