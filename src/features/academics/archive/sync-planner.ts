/**
 * 시트 레코드·Drive 목록·저장된 항목을 비교해 동기화 계획을 만드는 순수 함수입니다(DB·네트워크 쓰기 0).
 * 저장 유일성은 (sourceKey, driveFileId)이며 행 순서·행 번호에 결과가 좌우되지 않습니다.
 * 원본에서 사라진 항목은 삭제하지 않고 상태만 바꿉니다.
 * 비교 범위는 이번에 읽은 원본(source_scope)의 저장 항목뿐입니다. 다른 원본의 항목은 갱신·누락 처리하지 않습니다.
 */
import { createHash } from "node:crypto";
import type { ArchiveFile, ArchiveIssue, ArchiveRecord, ArchiveSubmitter } from "./contracts";

export const ARCHIVE_CATEGORIES = [
  "NEW",
  "CHANGED",
  "DUPLICATE",
  "PREVIOUS_VERSION",
  "UNLINKED",
  "SOURCE_MISSING",
  "ACCESS_REVOKED",
  "REVIEW_REQUIRED",
  "OTHER_SOURCE",
] as const;
export type ArchiveCategory = (typeof ARCHIVE_CATEGORIES)[number];

/** DB에 쓰는 항목 값. 키는 academic_archive_items의 열 이름입니다. */
export interface ArchiveItemValues {
  /** 관리 시트(문서·탭)를 구분하는 해시. 서버 밖으로 내보내지 않습니다. */
  source_scope: string;
  source_key: string;
  drive_file_id: string | null;
  head_revision_id: string | null;
  md5: string | null;
  sha256: string | null;
  mime_type: string | null;
  size_bytes: number | null;
  file_name: string;
  cohort: number | null;
  class_date: string | null;
  submitted_date: string | null;
  submitted_time: string | null;
  professor: string;
  field: string;
  assignment_title: string;
  group_label: string;
  unit: ArchiveRecord["unit"];
  submitters: ArchiveSubmitter[];
  version_status: ArchiveRecord["versionStatus"];
  availability: ArchiveRecord["availability"];
  has_mail_reference: boolean;
  issues: ArchiveIssue[];
  content_hash: string;
  access_status: "ACCESSIBLE" | "INACCESSIBLE" | "NO_FILE";
  source_status: "PRESENT" | "MISSING";
}

export interface StoredArchiveItem extends ArchiveItemValues {
  id: string;
  row_version: number;
  link_status: "UNLINKED" | "LINKED" | "RECHECK";
}

export interface ArchivePlanEntry {
  sourceKey: string;
  itemId: string | null;
  /** 진단용. 저장하지 않으며 원본에서 사라진 항목은 null입니다. */
  rowNumber: number | null;
  categories: ArchiveCategory[];
  issues: ArchiveIssue[];
}

export interface ArchiveSyncPlan {
  inserts: ArchiveItemValues[];
  updates: { id: string; expectedVersion: number; row: ArchiveItemValues }[];
  entries: ArchivePlanEntry[];
  summary: Record<ArchiveCategory, number>;
  /** 쓰기 내용 전체의 해시. 검토한 dry-run과 apply가 같은 계획인지 확인합니다. */
  planHash: string;
}

/** 사람이 확인할 필요가 없는 표시 */
const INFORMATIONAL = new Set<ArchiveIssue>(["DUPLICATE_ROW", "NO_DRIVE_FILE"]);

const fileKey = (sourceKey: string, fileId: string | null) => `${sourceKey}/${fileId ?? ""}`;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** 키 순서에 의존하지 않는 비교용 직렬화(jsonb는 객체 키 순서를 바꿉니다). */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => compare(a, b)))
      : item,
  );
}

function toValues(
  scope: string,
  record: ArchiveRecord,
  file: ArchiveFile | undefined,
  previous: StoredArchiveItem | undefined,
): ArchiveItemValues {
  const accessible = Boolean(file?.canDownload);
  // 접근할 수 없으면 마지막으로 확인한 파일 정보를 보존합니다.
  const known = accessible ? undefined : previous;
  return {
    source_scope: scope,
    source_key: record.sourceKey,
    drive_file_id: record.driveFileId,
    head_revision_id: accessible ? file!.headRevisionId : (known?.head_revision_id ?? null),
    md5: accessible ? file!.md5 : (known?.md5 ?? null),
    sha256: accessible ? file!.sha256 : (known?.sha256 ?? null),
    mime_type: accessible ? file!.mimeType : (known?.mime_type ?? null),
    size_bytes: accessible ? file!.sizeBytes : (known?.size_bytes ?? null),
    file_name: record.fileName || file?.name || previous?.file_name || "",
    cohort: record.cohort,
    class_date: record.classDate,
    submitted_date: record.submittedDate,
    submitted_time: record.submittedTime,
    professor: record.professor,
    field: record.field,
    assignment_title: record.assignmentTitle,
    group_label: record.groupLabel,
    unit: record.unit,
    submitters: [...record.submitters].sort((a, b) => compare(canonical(a), canonical(b))),
    version_status: record.versionStatus,
    availability: record.availability,
    has_mail_reference: record.hasMailReference,
    issues: [...new Set(record.issues)].sort(),
    content_hash: record.contentHash,
    access_status: !record.driveFileId ? "NO_FILE" : accessible ? "ACCESSIBLE" : "INACCESSIBLE",
    source_status: "PRESENT",
  };
}

/** 저장된 항목에서 쓰기 대상 열만 꺼냅니다. 승인자가 확인한 단위는 DB 함수가 지킵니다. */
function storedValues(item: ArchiveItemValues, keys: (keyof ArchiveItemValues)[]) {
  return Object.fromEntries(keys.map((key) => [key, item[key]])) as unknown as ArchiveItemValues;
}

function differs(item: StoredArchiveItem, next: ArchiveItemValues): boolean {
  const keys = (Object.keys(next) as (keyof ArchiveItemValues)[]).filter((key) => key !== "unit");
  return canonical(storedValues(item, keys)) !== canonical(storedValues(next, keys));
}

export function planArchiveSync(input: {
  records: ArchiveRecord[];
  files: ArchiveFile[];
  existing: StoredArchiveItem[];
  scope: string;
}): ArchiveSyncPlan {
  const files = new Map(input.files.map((file) => [file.fileId, file]));
  const existing = input.existing.filter((item) => item.source_scope === input.scope);
  // 다른 원본에 이미 있는 출처는 새로 만들지 않고 검토 대상으로만 알립니다.
  const elsewhere = new Map(
    input.existing
      .filter((item) => item.source_scope !== input.scope)
      .map((item) => [item.source_key, item.id]),
  );
  const stored = new Map(
    existing.map((item) => [fileKey(item.source_key, item.drive_file_id), item]),
  );
  const groups = [
    ...Map.groupBy(input.records, (record) => fileKey(record.sourceKey, record.driveFileId)),
  ].sort(([a], [b]) => compare(a, b));
  const sameContent = Map.groupBy(
    input.files.filter((file) => file.md5),
    (file) => file.md5,
  );
  const referenced = new Set(input.records.map((record) => record.driveFileId));

  const inserts: ArchiveItemValues[] = [];
  const updates: ArchiveSyncPlan["updates"] = [];
  const entries: ArchivePlanEntry[] = [];
  const seen = new Set<string>();
  // 정확히 일치하는 항목을 먼저 확보해야 파일 연결(NULL → 파일)이 남의 항목을 가져가지 않습니다.
  const exact = new Set(groups.flatMap(([key]) => stored.get(key)?.id ?? []));

  for (const [key, group] of groups) {
    const rows = [...group].sort((a, b) => a.rowNumber - b.rowNumber);
    const record = rows[0];
    const categories = new Set<ArchiveCategory>();
    const entry = (itemId: string | null) => {
      const issues = [...new Set(rows.flatMap((row) => row.issues))].sort();
      if (issues.some((issue) => !INFORMATIONAL.has(issue))) categories.add("REVIEW_REQUIRED");
      if (record.versionStatus === "PREVIOUS") categories.add("PREVIOUS_VERSION");
      entries.push({
        sourceKey: record.sourceKey,
        itemId,
        rowNumber: record.rowNumber,
        categories: ARCHIVE_CATEGORIES.filter((category) => categories.has(category)),
        issues,
      });
    };
    if (rows.length > 1) categories.add("DUPLICATE");

    let item = stored.get(key);
    if (!item && record.driveFileId) {
      const pending = stored.get(fileKey(record.sourceKey, null));
      if (pending && !exact.has(pending.id) && !seen.has(pending.id)) item = pending;
    }
    // 같은 키의 행 내용이 서로 다르면 어느 쪽도 고르지 않습니다.
    if (new Set(rows.map((row) => row.contentHash)).size > 1) {
      if (item) seen.add(item.id);
      categories.add("REVIEW_REQUIRED");
      entry(item?.id ?? null);
      continue;
    }
    // 시트에서 파일 링크만 지워진 경우 새 항목을 만들거나 기존 연결을 끊지 않습니다.
    if (!item && !record.driveFileId) {
      const detached = existing.filter(
        (other) => other.source_key === record.sourceKey && !exact.has(other.id),
      );
      if (detached.length) {
        for (const other of detached) seen.add(other.id);
        categories.add("REVIEW_REQUIRED");
        entry(detached[0].id);
        continue;
      }
    }

    const foreign = item ? undefined : elsewhere.get(record.sourceKey);
    if (foreign) {
      categories.add("OTHER_SOURCE");
      categories.add("REVIEW_REQUIRED");
      entry(foreign);
      continue;
    }

    const file = record.driveFileId ? files.get(record.driveFileId) : undefined;
    const next = toValues(input.scope, record, file, item);
    if (next.access_status === "INACCESSIBLE") categories.add("ACCESS_REVOKED");
    // 내용이 같은 다른 파일은 합치지 않고 검토 대상으로만 알립니다.
    if (
      file?.md5 &&
      sameContent.get(file.md5)!.some((o) => o.fileId !== file.fileId && referenced.has(o.fileId))
    ) {
      categories.add("DUPLICATE");
      categories.add("REVIEW_REQUIRED");
    }
    if (!item) {
      categories.add("NEW");
      categories.add("UNLINKED");
      inserts.push(next);
    } else {
      seen.add(item.id);
      if (item.link_status !== "LINKED") categories.add("UNLINKED");
      if (item.link_status === "RECHECK") categories.add("REVIEW_REQUIRED");
      if (differs(item, next)) {
        categories.add("CHANGED");
        if (item.link_status === "LINKED") categories.add("REVIEW_REQUIRED");
        updates.push({ id: item.id, expectedVersion: item.row_version, row: next });
      }
    }
    entry(item?.id ?? null);
  }

  for (const item of [...existing].sort((a, b) => compare(a.id, b.id))) {
    if (seen.has(item.id)) continue;
    entries.push({
      sourceKey: item.source_key,
      itemId: item.id,
      rowNumber: null,
      categories: ["SOURCE_MISSING"],
      issues: item.issues,
    });
    if (item.source_status === "MISSING") continue;
    const keys = Object.keys(item).filter(
      (key) => !["id", "row_version", "link_status"].includes(key),
    ) as (keyof ArchiveItemValues)[];
    updates.push({
      id: item.id,
      expectedVersion: item.row_version,
      row: { ...storedValues(item, keys), source_status: "MISSING" },
    });
  }

  const summary = Object.fromEntries(
    ARCHIVE_CATEGORIES.map((category) => [
      category,
      entries.filter((entry) => entry.categories.includes(category)).length,
    ]),
  ) as Record<ArchiveCategory, number>;
  const planHash = createHash("sha256").update(canonical({ inserts, updates })).digest("hex");
  return { inserts, updates, entries, summary, planHash };
}
