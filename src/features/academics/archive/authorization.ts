/**
 * 아카이브의 기능 플래그와 인가. 1차 범위는 지정 학사 승인자의 읽기·연결 승인뿐입니다.
 * 홈페이지 ADMIN·FACULTY 역할이나 어드바이저·조교 배정만으로는 권한이 생기지 않습니다.
 */
import "server-only";
import { requireAcademicApprover } from "@/lib/academic-admin";

export const ARCHIVE_SERVICE_ERROR_CODES = [
  "DISABLED",
  "FORBIDDEN",
  "INVALID_INPUT",
  "NOT_FOUND",
  "COHORT_MISMATCH",
  "INDIVIDUAL_CONFLICT",
  "PLAN_STALE",
  "SOURCE_EMPTY",
  "ITEM_STALE",
  "APPLY_NOT_ALLOWED",
  "NOT_DOWNLOADABLE",
  "NOT_CONFIGURED",
  "FAILED",
] as const;
export type ArchiveServiceErrorCode = (typeof ARCHIVE_SERVICE_ERROR_CODES)[number];

/** 메시지는 코드뿐이며 식별자·개인정보를 담지 않습니다. */
export class ArchiveServiceError extends Error {
  constructor(readonly code: ArchiveServiceErrorCode) {
    super(`ARCHIVE_${code}`);
    this.name = "ArchiveServiceError";
  }
}

export function isArchiveEnabled(): boolean {
  return process.env.ACADEMIC_ENABLED === "true" && process.env.ACADEMIC_ARCHIVE_ENABLED === "true";
}

/** 요청마다 플래그 → 현재 세션이 지정 승인자인지 확인하고 승인자 ID를 돌려줍니다. */
export async function requireArchiveApprover(): Promise<string> {
  if (!isArchiveEnabled()) throw new ArchiveServiceError("DISABLED");
  try {
    return await requireAcademicApprover();
  } catch {
    throw new ArchiveServiceError("FORBIDDEN");
  }
}
