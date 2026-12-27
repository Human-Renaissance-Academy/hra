/**
 * Drive 과제 아카이브(#164)의 공용 계약.
 * 시트 원본 셀, Drive 파일 메타데이터, 정규화 레코드, 고정 오류 코드를 정의합니다.
 * G1 제출 테이블·상태와는 논리적으로 분리되며, 여기의 값은 학적·계정 연결 근거가 아닙니다.
 */

/** 관리 시트의 필수 열. 키는 코드, 값은 시트 머리글입니다. */
export const ARCHIVE_COLUMNS = {
  cohort: "기수",
  classDate: "수업일",
  professor: "담당교수",
  field: "분야",
  assignmentTitle: "과제명",
  group: "조",
  submitter: "제출자",
  submittedAt: "제출일",
  versionStatus: "버전상태",
  note: "비고",
  emailSubject: "이메일제목",
  messageLink: "메일링크",
  fileName: "드라이브_파일명",
  fileLink: "드라이브_링크",
} as const;
export type ArchiveColumn = keyof typeof ARCHIVE_COLUMNS;

/** 표시값과 칩·메모·링크를 보존한 셀. people은 사용자 칩의 이메일입니다. */
export interface RawCell {
  text: string;
  number: number | null;
  note: string;
  people: string[];
  links: string[];
}
export const EMPTY_CELL: RawCell = { text: "", number: null, note: "", people: [], links: [] };

export interface RawArchiveRow {
  /** 진단용 행 번호. 정렬로 바뀌므로 식별자로 저장하지 않습니다. */
  rowNumber: number;
  cells: Record<ArchiveColumn, RawCell>;
}

export interface ArchiveFile {
  fileId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  md5: string | null;
  sha256: string | null;
  headRevisionId: string | null;
  modifiedTime: string | null;
  canDownload: boolean;
}

export const ARCHIVE_ERROR_CODES = [
  "AUTH_FAILED",
  "PERMISSION_DENIED",
  "NOT_FOUND",
  "RATE_LIMITED",
  "UNAVAILABLE",
  "TIMEOUT",
  "ABORTED",
  "REDIRECT_BLOCKED",
  "INVALID_RESPONSE",
  "SCHEMA_MISMATCH",
  "INVALID_FILE_ID",
  "OUTSIDE_FOLDER",
  "SHORTCUT_REJECTED",
  "UNSUPPORTED_TYPE",
  "TOO_LARGE",
  "CHANGED",
  "LIMIT_EXCEEDED",
] as const;
export type ArchiveErrorCode = (typeof ARCHIVE_ERROR_CODES)[number];

/** 오류 메시지는 코드뿐입니다. URL·파일 ID·공급자 응답 본문을 담지 않습니다. */
export class ArchiveError extends Error {
  constructor(readonly code: ArchiveErrorCode) {
    super(`ARCHIVE_${code}`);
    this.name = "ArchiveError";
  }
}

export type ArchiveIssue =
  | "INVALID_COHORT"
  | "INVALID_CLASS_DATE"
  | "INVALID_SUBMITTED_AT"
  | "MISSING_TITLE"
  | "MISSING_SUBMITTER"
  | "SUBMITTER_LABEL_MISMATCH"
  | "MULTIPLE_SUBMITTERS"
  | "UNIT_UNKNOWN"
  | "VERSION_UNKNOWN"
  | "PREVIOUS_WITHOUT_FILE"
  | "NO_DRIVE_FILE"
  | "SEPARATE_STORAGE_EXPIRED"
  | "EXTERNAL_LINK"
  | "MULTIPLE_FILE_LINKS"
  | "DUPLICATE_ROW"
  | "SOURCE_KEY_COLLISION"
  | "SHARED_FILE";

/** DRIVE 외의 값은 앱에서 원본을 제공할 수 없는 사유입니다. */
export type ArchiveAvailability =
  "DRIVE" | "SEPARATE_STORAGE" | "MAIL_ONLY" | "EXTERNAL_LINK" | "MISSING";

export interface ArchiveSubmitter {
  /** 사용자 칩의 이메일(소문자). 일반 문자열 행은 null입니다. */
  email: string | null;
  /** 칩 메모의 표시명 또는 셀 문자열. */
  label: string;
}

export interface ArchiveRecord {
  /**
   * 행 번호·버전상태·파일 ID에 의존하지 않는 출처 키. 저장 유일성은 (sourceKey, driveFileId)입니다.
   * salt 없는 해시이고 재료에 이메일이 있으므로 개인정보로 취급하며 로그·외부에 내보내지 않습니다.
   */
  sourceKey: string;
  /** 정규화한 메타데이터 전체의 해시. 변경 감지에만 씁니다. */
  contentHash: string;
  cohort: number | null;
  /** 수업일과 제출일은 별개입니다. 모두 KST 달력값입니다. */
  classDate: string | null;
  submittedDate: string | null;
  submittedTime: string | null;
  professor: string;
  field: string;
  assignmentTitle: string;
  groupLabel: string;
  /** 시트의 '조' 열만 본 값. 확인 전이며 조 제출을 조원 전원의 실적으로 보지 않습니다. */
  unit: "INDIVIDUAL" | "GROUP" | "UNKNOWN";
  submitters: ArchiveSubmitter[];
  versionStatus: "FINAL" | "PREVIOUS" | "UNKNOWN";
  note: string;
  fileName: string;
  driveFileId: string | null;
  availability: ArchiveAvailability;
  hasMailReference: boolean;
  issues: ArchiveIssue[];
  rowNumber: number;
}
