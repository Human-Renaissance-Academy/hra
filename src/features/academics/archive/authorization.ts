/**
 * 아카이브의 기능 플래그와 인가. 관리(동기화·연결·허용)는 지정 학사 승인자만 합니다.
 * 학생·교수 열람(portal)은 별도 플래그 뒤에 있으며 계정 확인은 portal-service가,
 * 항목 판정은 DB가 맡습니다. 여러 layout이 import하므로 세션 모듈을 더 끌어오지 않습니다.
 * 홈페이지 ADMIN·FACULTY 역할이나 어드바이저·조교 배정만으로는 권한이 없습니다.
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
  "FACULTY_UNLINKED",
  "NOT_GRANTABLE",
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

/** 학생·교수 열람. 아카이브 플래그에 더해 별도 플래그가 정확히 "true"여야 하며 기본은 꺼짐입니다. */
export function isArchivePortalEnabled(audience: ArchiveAudience): boolean {
  if (!isArchiveEnabled()) return false;
  // 기존 공통 플래그만으로 어느 쪽도 열지 않습니다.
  if (audience === "STUDENT") return process.env.ACADEMIC_ARCHIVE_STUDENT_ENABLED === "true";
  return (
    audience === "FACULTY" &&
    process.env.ACADEMIC_FACULTY_REVIEW_ENABLED === "true" &&
    process.env.ACADEMIC_ARCHIVE_FACULTY_ENABLED === "true"
  );
}

export type ArchiveAudience = "STUDENT" | "FACULTY";
