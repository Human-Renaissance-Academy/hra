/**
 * 아카이브 화면의 한국어 표기입니다. 서버·클라이언트 컴포넌트가 함께 씁니다.
 */
import type { ArchiveIssue } from "./contracts";
import type { ArchiveCategory, StoredArchiveItem } from "./sync-planner";

export const VERSION_LABELS: Record<StoredArchiveItem["version_status"], string> = {
  FINAL: "최종본",
  PREVIOUS: "이전 버전",
  UNKNOWN: "버전 미확인",
};
export const LINK_LABELS: Record<StoredArchiveItem["link_status"], string> = {
  UNLINKED: "미연결",
  LINKED: "연결됨",
  RECHECK: "재확인 필요",
};
export const UNIT_LABELS: Record<StoredArchiveItem["unit"], string> = {
  INDIVIDUAL: "개인",
  GROUP: "조별",
  UNKNOWN: "구분 불명확",
};
export const AVAILABILITY_LABELS: Record<StoredArchiveItem["availability"], string> = {
  DRIVE: "Drive 보관",
  SEPARATE_STORAGE: "대용량 별도 관리",
  MAIL_ONLY: "메일에만 있음",
  EXTERNAL_LINK: "외부 링크",
  MISSING: "파일 없음",
};
export const CATEGORY_LABELS: Record<ArchiveCategory, string> = {
  NEW: "새 항목",
  CHANGED: "변경",
  DUPLICATE: "중복",
  PREVIOUS_VERSION: "이전 버전",
  UNLINKED: "미연결",
  SOURCE_MISSING: "원본 누락",
  ACCESS_REVOKED: "접근 권한 철회",
  REVIEW_REQUIRED: "검토 필요",
  OTHER_SOURCE: "다른 원본에 있음",
};
export const ISSUE_LABELS: Record<ArchiveIssue, string> = {
  INVALID_COHORT: "기수를 읽을 수 없음",
  INVALID_CLASS_DATE: "수업일을 읽을 수 없음",
  INVALID_SUBMITTED_AT: "제출일을 읽을 수 없음",
  MISSING_TITLE: "과제명 없음",
  MISSING_SUBMITTER: "제출자 없음",
  SUBMITTER_LABEL_MISMATCH: "제출자 칩과 표시명 메모가 다름",
  MULTIPLE_SUBMITTERS: "제출자가 여러 명",
  UNIT_UNKNOWN: "개인·조별 구분 불명확",
  VERSION_UNKNOWN: "버전상태 불명확",
  PREVIOUS_WITHOUT_FILE: "이전 버전의 Drive 파일 없음",
  NO_DRIVE_FILE: "Drive 파일 없음",
  SEPARATE_STORAGE_EXPIRED: "대용량 첨부 만료",
  EXTERNAL_LINK: "Drive 밖 링크",
  MULTIPLE_FILE_LINKS: "파일 링크가 여러 개",
  DUPLICATE_ROW: "같은 행이 반복됨",
  SOURCE_KEY_COLLISION: "출처가 같은데 내용이 다른 행",
  SHARED_FILE: "여러 행이 같은 파일을 가리킴",
};

/** 시트를 고치면 새 항목이 생기는 동작을 화면에서 알립니다. */
export const SOURCE_KEY_NOTICE =
  "시트에서 과제명·조·수업일·제출일·기수·제출자·파일명·메일 정보를 고치면 새 항목으로 나타나고, 이전 항목은 '원본 누락'이 됩니다. 연결은 이전 항목에 남으므로 검토 후 다시 연결하세요. 자동으로 합치지 않습니다.";

/** 원본을 내려받을 수 없는 이유. 내려받을 수 있으면 null입니다. */
export function unavailableReason(item: {
  availability: StoredArchiveItem["availability"];
  accessStatus: StoredArchiveItem["access_status"];
  sourceStatus: StoredArchiveItem["source_status"];
}): string | null {
  if (item.sourceStatus === "MISSING") return "관리 시트에서 사라진 항목(원본 누락)";
  if (item.accessStatus === "INACCESSIBLE") return "원본에 접근할 수 없음(삭제·이동·권한 철회)";
  if (item.accessStatus === "NO_FILE") return AVAILABILITY_LABELS[item.availability];
  return null;
}

export function formatSize(bytes: number | null): string {
  if (bytes === null) return "크기 미확인";
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
}

/** 같은 이름을 구분하도록 명부의 학생 식별자 끝 8자리만 덧붙입니다. */
export function studentLabel(displayName: string, studentId: string, cohortName?: string): string {
  return `${displayName}${cohortName ? ` (${cohortName})` : ""} · 식별자 끝 ${studentId.slice(-8)}`;
}

export function hasDuplicateNames(students: { displayName: string }[]): boolean {
  return new Set(students.map((student) => student.displayName)).size < students.length;
}

export const DUPLICATE_NAME_NOTICE =
  "같은 이름의 학생이 있습니다. 학생 명부의 학생 식별자를 확인한 뒤 선택하세요.";
