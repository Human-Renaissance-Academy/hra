/**
 * 학생 본인·허용된 교수의 과거 과제 읽기 전용 Application Service입니다(#143 권한안, 기본 비활성).
 * 사용처: `/member/archive`, `/member/archive/review`, `/api/academic/archive/{mine,review}/[id]/file`.
 * 호출마다 플래그와 세션을 확인하며, 볼 수 있는 항목은 DB 함수가 현재의 연결·허용으로 판정합니다.
 */
import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod/v4";
import { AcademicAccessError, requireAcademicStudent } from "@/lib/academic-permissions";
import { isValidUuid } from "@/lib/auth-session";
import { getRequestSession } from "@/lib/request-session";
import { database, type ArchiveDownloadGrant } from "./application-service";
import { ArchiveServiceError, isArchivePortalEnabled, type ArchiveAudience } from "./authorization";
import { unavailableReason } from "./labels";
import * as repository from "./repository";
import type { StoredArchiveItem } from "./sync-planner";

/** 제출자 표기·연결 후보·검토 코드·해시·원본 식별자는 담지 않습니다. */
export interface ArchivePortalItem {
  id: string;
  cohort: number | null;
  classDate: string | null;
  submittedDate: string | null;
  professor: string;
  field: string;
  assignmentTitle: string;
  unit: StoredArchiveItem["unit"];
  versionStatus: StoredArchiveItem["version_status"];
  fileName: string;
  sizeBytes: number | null;
  /** 내려받을 수 없는 이유. 내려받을 수 있으면 null입니다. */
  unavailable: string | null;
}

const PAGE_SIZE = 50;

/** 요청마다 플래그 → 현재 세션을 확인해 열람 계정 ID를 돌려줍니다. 항목 권한은 별도로 판정합니다. */
async function requireArchiveViewer(audience: ArchiveAudience): Promise<string> {
  if (!isArchivePortalEnabled(audience)) throw new ArchiveServiceError("DISABLED");
  if (audience === "STUDENT") {
    try {
      return (await requireAcademicStudent()).userId;
    } catch (error) {
      if (error instanceof AcademicAccessError && error.code !== "UNAVAILABLE") {
        throw new ArchiveServiceError("FORBIDDEN");
      }
      throw new ArchiveServiceError("FAILED");
    }
  }
  const user = (await getRequestSession())?.user;
  if (!user || !isValidUuid(user.id) || user.role === "PENDING") {
    throw new ArchiveServiceError("FORBIDDEN");
  }
  return user.id;
}

export const portalFilter = z.object({
  cohort: z.coerce.number().int().min(0).max(999).optional(),
  classDate: z.iso.date().optional(),
  field: z.string().max(200).optional(),
  title: z.string().max(200).optional(),
  version: z.enum(["FINAL", "UNKNOWN"]).optional(),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
});

export async function listPortalArchive(
  audience: ArchiveAudience,
  input: z.input<typeof portalFilter> = {},
) {
  const userId = await requireArchiveViewer(audience);
  const parsed = portalFilter.safeParse(input);
  if (!parsed.success) throw new ArchiveServiceError("INVALID_INPUT");
  const query = parsed.data;
  const [rows, options] = await database(() =>
    Promise.all([
      repository.selectPortalItems(audience, userId, {
        cohort: query.cohort ?? null,
        classDate: query.classDate ?? null,
        field: query.field || null,
        title: query.title?.trim() || null,
        versionStatus: query.version ?? null,
        // 한 건을 더 읽어 다음 페이지 유무를 확인합니다.
        limit: PAGE_SIZE + 1,
        offset: (query.page - 1) * PAGE_SIZE,
      }),
      repository.selectPortalOptions(audience, userId),
    ]),
  );
  return {
    items: rows.slice(0, PAGE_SIZE).map(toPortalItem),
    hasNext: rows.length > PAGE_SIZE,
    cohorts: [...new Set(options.flatMap((row) => (row.cohort === null ? [] : [row.cohort])))].sort(
      (a, b) => b - a,
    ),
    fields: [...new Set(options.map((row) => row.field).filter(Boolean))].sort(),
  };
}

function toPortalItem(row: repository.ArchiveItemRow): ArchivePortalItem {
  return {
    id: row.id,
    cohort: row.cohort,
    classDate: row.class_date,
    submittedDate: row.submitted_date,
    professor: row.professor,
    field: row.field,
    assignmentTitle: row.assignment_title,
    unit: row.unit,
    versionStatus: row.version_status,
    fileName: portalFileName(row.file_name),
    sizeBytes: row.size_bytes,
    unavailable: unavailableReason({
      availability: row.availability,
      accessStatus: row.access_status,
      sourceStatus: row.source_status,
    }),
  };
}

/** 볼 수 없는 항목과 없는 항목은 구분하지 않습니다. 감사 함수가 권한을 한 번 더 판정합니다. */
export async function authorizePortalDownload(
  audience: ArchiveAudience,
  itemId: string,
): Promise<ArchiveDownloadGrant> {
  const userId = await requireArchiveViewer(audience);
  const id = z.uuid().safeParse(itemId);
  if (!id.success) throw new ArchiveServiceError("NOT_FOUND");
  const item = await database(() => repository.selectPortalItem(audience, userId, id.data));
  if (!item) throw new ArchiveServiceError("NOT_FOUND");
  const correlationId = randomUUID();
  const downloadable = item.drive_file_id !== null && item.access_status === "ACCESSIBLE";
  await database(() =>
    repository.insertPortalDownload(
      audience,
      userId,
      correlationId,
      item.id,
      downloadable ? "AUTHORIZED" : "NOT_DOWNLOADABLE",
    ),
  );
  if (!downloadable) throw new ArchiveServiceError("NOT_DOWNLOADABLE");
  return {
    actorId: userId,
    correlationId,
    itemId: item.id,
    driveFileId: item.drive_file_id!,
    expected: { md5: item.md5, sha256: item.sha256, headRevisionId: item.head_revision_id },
    fileName: portalFileName(item.file_name),
    mimeType: item.mime_type,
    sizeBytes: item.size_bytes,
  };
}

export async function recordPortalDownloadFailure(
  audience: ArchiveAudience,
  grant: Pick<ArchiveDownloadGrant, "actorId" | "itemId" | "correlationId">,
) {
  await database(() =>
    repository.insertPortalDownload(
      audience,
      grant.actorId,
      grant.correlationId,
      grant.itemId,
      "FAILED",
    ),
  );
}

// 원본 이름에 제출자 이름이나 연락처가 포함될 수 있습니다.
function portalFileName(original: string) {
  const extension = /[.](pdf|hwp|hwpx|docx?|pptx?|xlsx?|txt|odt|png|jpe?g|zip)$/i.exec(original);
  return "과거 과제" + (extension?.[0].toLowerCase() ?? "");
}
