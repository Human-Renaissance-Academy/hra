/**
 * 시트 행을 ArchiveRecord로 바꾸는 순수 함수. DB·네트워크를 사용하지 않습니다.
 * 애매한 값은 추정하지 않고 issues에 남깁니다. 이메일·이름으로 계정이나 학적을 연결하지 않습니다.
 */
import { createHash } from "node:crypto";
import type {
  ArchiveAvailability,
  ArchiveIssue,
  ArchiveRecord,
  ArchiveSubmitter,
  RawArchiveRow,
  RawCell,
} from "./contracts";

export const DRIVE_FILE_ID = /^[A-Za-z0-9_-]{10,200}$/;

/** 허용한 Google 파일 URL 형태에서만 ID를 꺼냅니다. 폴더·외부·리디렉션 URL은 null입니다. */
export function parseDriveFileId(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  let id: string | null | undefined;
  if (url.hostname === "drive.google.com") {
    id =
      url.pathname === "/open" || url.pathname === "/uc"
        ? url.searchParams.get("id")
        : /^\/file\/(?:u\/\d+\/)?d\/([^/]+)/.exec(url.pathname)?.[1];
  } else if (url.hostname === "docs.google.com") {
    id = /^\/(?:document|presentation|spreadsheets)\/(?:u\/\d+\/)?d\/([^/]+)/.exec(
      url.pathname,
    )?.[1];
  }
  return id && DRIVE_FILE_ID.test(id) ? id : null;
}

const clean = (value: string) => value.normalize("NFC").replace(/\s+/g, " ").trim();
const hash = (values: unknown) => createHash("sha256").update(JSON.stringify(values)).digest("hex");

/** '18', '18기', 'HRA18' 표기만 인정합니다. 다른 접두사·0으로 시작하는 수·세 자리 수는 거부합니다. */
const COHORT = /^(?:HRA[ -]?)?([1-9]\d?)\s*기?$/;
/** 칩 셀 메모가 표시명 앞에 붙이는 알려진 안내 문구 */
const SUBMITTER_NOTE_PREFIX = /^원본 메일 제출자 표시명\s*[:：]\s*/;

/** 비어 있음을 뜻하는 표기 */
const BLANK = /^(|[-–—ㅡ]+|[xX]|없음|해당\s*없음|N\/?A)$/i;
/** 알려진 조 표기만 조별로 봅니다. 그 밖의 값은 추정하지 않습니다. */
const GROUP =
  /^([1-9]\d?\s*(조|팀)?|[A-Z가나다라마바사아]\s*(조|팀)|[1-9]\d?\s*,\s*[1-9]\d?\s*조|조별|팀별)$/;

/** 존재하는 달력 날짜만 YYYY-MM-DD로 만듭니다. */
function calendar(year: number, month: number, day: number): string | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (year < 2000 || year > 2100 || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day)
    return null;
  return date.toISOString().slice(0, 10);
}

/** 시트의 날짜 일련번호(1899-12-30 기준) 또는 'YYYY-MM-DD'·'YYYY. M. D.' 문자열을 해석합니다. */
export function parseSheetDate(cell: RawCell): { date: string; time: string | null } | null {
  if (cell.number !== null) {
    if (cell.number < 36526 || cell.number > 73415) return null;
    const minutes = Math.round(cell.number * 1440);
    const iso = new Date(Date.UTC(1899, 11, 30) + minutes * 60_000).toISOString();
    return { date: iso.slice(0, 10), time: minutes % 1440 ? iso.slice(11, 16) : null };
  }
  const match =
    /^(\d{4})\s*[-./]\s*(\d{1,2})\s*[-./]\s*(\d{1,2})\.?(?:\s*\([월화수목금토일]\))?(?:[\sT]+(오전|오후)?\s*(\d{1,2}):(\d{2})(?::\d{2})?)?$/.exec(
      clean(cell.text),
    );
  if (!match) return null;
  const date = calendar(Number(match[1]), Number(match[2]), Number(match[3]));
  if (!date) return null;
  if (!match[5]) return { date, time: null };
  let hour = Number(match[5]);
  if (match[4]) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (match[4] === "오후" ? 12 : 0);
  }
  if (hour > 23 || Number(match[6]) > 59) return null;
  return { date, time: `${String(hour).padStart(2, "0")}:${match[6]}` };
}

/** 사용자 칩이 있으면 이메일과 메모 표시명, 없으면 셀 문자열을 그대로 둡니다. */
function readSubmitters(cell: RawCell, issues: ArchiveIssue[]): ArchiveSubmitter[] {
  const text = clean(cell.text);
  const note = clean(cell.note).replace(SUBMITTER_NOTE_PREFIX, "");
  const emails = [...new Set(cell.people.map((email) => email.trim().toLowerCase()))].filter(
    Boolean,
  );
  if (emails.length === 0) {
    if (!text) issues.push("MISSING_SUBMITTER");
    return text ? [{ email: null, label: text }] : [];
  }
  if (emails.length > 1) {
    issues.push("MULTIPLE_SUBMITTERS");
    return emails.map((email) => ({ email, label: "" }));
  }
  // 칩 표시값이 그 이메일 자체이거나 '@'이면 이름이 아니므로 메모와 비교하지 않습니다.
  const shown = text === "@" || text.toLowerCase() === emails[0] ? "" : text;
  if (note && shown && note !== shown) issues.push("SUBMITTER_LABEL_MISMATCH");
  return [{ email: emails[0], label: note || shown }];
}

function readVersion(text: string): ArchiveRecord["versionStatus"] {
  const value = text.replace(/\s/g, "");
  if (/^(최종|최종본|최신|최신본)$/.test(value)) return "FINAL";
  if (/^(이전|이전본|이전버전|구버전|과거|과거본)$/.test(value)) return "PREVIOUS";
  return "UNKNOWN";
}

/** 대용량 첨부 상태 표기. 최종·이전 여부는 알 수 없으므로 버전상태는 UNKNOWN으로 둡니다. */
function readSeparateStatus(text: string): "VALID" | "EXPIRED" | null {
  const match = /^대용량(유효|만료)$/.exec(text.replace(/\s/g, ""));
  return match ? (match[1] === "만료" ? "EXPIRED" : "VALID") : null;
}

/** Google 문서 형식 링크는 원본 파일이 아닙니다. Office 호환 모드(rtpof)는 업로드 파일입니다. */
function isNativeDocumentLink(value: string): boolean {
  if (!parseDriveFileId(value)) return false;
  const url = new URL(value.trim());
  return url.hostname === "docs.google.com" && url.searchParams.get("rtpof") !== "true";
}

function readFile(
  nameCell: RawCell,
  linkCell: RawCell,
  note: string,
  separateStatus: ReturnType<typeof readSeparateStatus>,
  hasMailReference: boolean,
  issues: ArchiveIssue[],
): { driveFileId: string | null; availability: ArchiveAvailability } {
  const candidates = [
    ...linkCell.links,
    ...nameCell.links,
    ...(linkCell.text.match(/https?:\/\/\S+/g) ?? []),
  ];
  const ids = new Set<string>();
  let external = false;
  for (const candidate of candidates) {
    const id = isNativeDocumentLink(candidate) ? null : parseDriveFileId(candidate);
    if (id) ids.add(id);
    else external = true;
  }
  if (external) issues.push("EXTERNAL_LINK");
  if (ids.size === 1) return { driveFileId: [...ids][0], availability: "DRIVE" };
  if (ids.size > 1) {
    // 파일은 있으나 어느 것인지 정할 수 없습니다. 메일 전용·원본 없음 표시를 붙이지 않습니다.
    issues.push("MULTIPLE_FILE_LINKS");
    return { driveFileId: null, availability: "MISSING" };
  }
  issues.push("NO_DRIVE_FILE");
  if (separateStatus === "EXPIRED") issues.push("SEPARATE_STORAGE_EXPIRED");
  const separate =
    separateStatus !== null || /대용량|별도\s*(관리|보관|저장)/.test(`${note} ${linkCell.text}`);
  return {
    driveFileId: null,
    availability: separate
      ? "SEPARATE_STORAGE"
      : external
        ? "EXTERNAL_LINK"
        : hasMailReference
          ? "MAIL_ONLY"
          : "MISSING",
  };
}

function normalizeRow({ cells, rowNumber }: RawArchiveRow): ArchiveRecord {
  const issues: ArchiveIssue[] = [];
  const cohortMatch = COHORT.exec(clean(cells.cohort.text));
  const cohort = cohortMatch ? Number(cohortMatch[1]) : null;
  if (cohort === null) issues.push("INVALID_COHORT");
  const classDate = parseSheetDate(cells.classDate)?.date ?? null;
  if (!classDate) issues.push("INVALID_CLASS_DATE");
  const submitted = parseSheetDate(cells.submittedAt);
  if (!submitted) issues.push("INVALID_SUBMITTED_AT");
  const assignmentTitle = clean(cells.assignmentTitle.text);
  if (!assignmentTitle) issues.push("MISSING_TITLE");
  const groupLabel = clean(cells.group.text);
  const unit = /^개인(\s*과제)?$/.test(groupLabel)
    ? "INDIVIDUAL"
    : GROUP.test(groupLabel)
      ? "GROUP"
      : "UNKNOWN";
  if (unit === "UNKNOWN") issues.push("UNIT_UNKNOWN");
  const submitters = readSubmitters(cells.submitter, issues);
  const versionStatus = readVersion(cells.versionStatus.text);
  if (versionStatus === "UNKNOWN") issues.push("VERSION_UNKNOWN");
  const note = clean(cells.note.text);
  const fileName = clean(cells.fileName.text);
  const mail = [
    clean(cells.emailSubject.text),
    cells.messageLink.links[0] ?? clean(cells.messageLink.text),
  ];
  const hasMailReference = mail.some((value) => !BLANK.test(value));
  const separateStatus = readSeparateStatus(cells.versionStatus.text);
  const file = readFile(
    cells.fileName,
    cells.fileLink,
    note,
    separateStatus,
    hasMailReference,
    issues,
  );
  if (versionStatus === "PREVIOUS" && issues.includes("NO_DRIVE_FILE"))
    issues.push("PREVIOUS_WITHOUT_FILE");

  const sourceKey = hash([
    "sheet-v1",
    cohort ?? clean(cells.cohort.text),
    classDate ?? clean(cells.classDate.text),
    assignmentTitle,
    groupLabel,
    submitters.map((item) => item.email ?? item.label).sort(),
    submitted ?? clean(cells.submittedAt.text),
    fileName,
    mail,
  ]);
  const values = {
    cohort,
    classDate,
    submittedDate: submitted?.date ?? null,
    submittedTime: submitted?.time ?? null,
    professor: clean(cells.professor.text),
    field: clean(cells.field.text),
    assignmentTitle,
    groupLabel,
    unit,
    submitters,
    versionStatus,
    note,
    fileName,
    ...file,
    hasMailReference,
  } as const;
  // 유효→만료 변경도 동기화에서 변경으로 보이도록 내용 해시에 포함합니다.
  const contentHash = hash(
    issues.includes("SEPARATE_STORAGE_EXPIRED") ? { ...values, separateExpired: true } : values,
  );
  return { ...values, sourceKey, contentHash, issues, rowNumber };
}

/** 줄마다 적힌 파일명과 URL을 허용 폴더 목록과 대조합니다. 복수 첨부의 승인 단위는 파일입니다. */
function normalizeAttachments(
  row: RawArchiveRow,
  listing: ReadonlyMap<string, string>,
): ArchiveRecord[] {
  const { fileName, fileLink } = row.cells;
  const lines = (text: string) =>
    text
      .trim()
      .split(/\r?\n/)
      .map((value) => value.trim().normalize("NFC"));
  const urls = lines(fileLink.text);
  if (urls.length < 2 || !urls.some((url) => url.startsWith("https://")))
    return [normalizeRow(row)];
  const labels = lines(fileName.text);
  const ids = urls.map(parseDriveFileId);
  if (
    readVersion(row.cells.versionStatus.text) === "FINAL" &&
    labels.length === urls.length &&
    new Set(labels).size === labels.length &&
    new Set(ids).size === ids.length &&
    !fileName.links.length &&
    !fileLink.links.length &&
    urls.every(
      (url, index) =>
        /^https:\/\/drive\.google\.com\/file\/d\/[\w-]+\/view(?:\?usp=drivesdk)?$/.test(url) &&
        ids[index] &&
        labels[index] &&
        listing.get(ids[index]!) === labels[index],
    )
  ) {
    return urls.map((url, index) => {
      const record = normalizeRow({
        ...row,
        cells: {
          ...row.cells,
          fileName: { ...fileName, text: labels[index] },
          fileLink: { ...fileLink, text: url },
        },
      });
      record.issues.push("MULTIPLE_FILE_LINKS");
      return record;
    });
  }
  // 하나만 파싱되는 혼합 링크도 임의로 선택하지 않습니다.
  const pending = normalizeRow(row);
  if (!pending.issues.includes("MULTIPLE_FILE_LINKS")) pending.issues.push("MULTIPLE_FILE_LINKS");
  return [{ ...pending, driveFileId: null, availability: "MISSING" }];
}

/** 빈 행은 버리고, 행 사이의 중복·키 충돌·파일 공유를 표시합니다. 입력 순서에 결과 키가 좌우되지 않습니다. */
export function normalizeArchiveRows(
  rows: RawArchiveRow[],
  listing?: readonly { fileId: string; name: string }[],
): ArchiveRecord[] {
  const names = new Map(listing?.map((file) => [file.fileId, file.name.normalize("NFC")]));
  const records = rows
    .filter((row) =>
      Object.values(row.cells).some((cell) => cell.text.trim() || cell.people.length),
    )
    .flatMap((row) => normalizeAttachments(row, names));
  const byKey = Map.groupBy(records, (record) => record.sourceKey);
  const byFile = Map.groupBy(
    records.filter((record) => record.driveFileId),
    (record) => record.driveFileId,
  );
  for (const group of byKey.values()) {
    if (group.length < 2) continue;
    const distinct = new Set(group.map((record) => record.contentHash)).size;
    for (const record of group)
      record.issues.push(distinct === 1 ? "DUPLICATE_ROW" : "SOURCE_KEY_COLLISION");
  }
  for (const group of byFile.values()) {
    if (new Set(group.map((record) => record.sourceKey)).size < 2) continue;
    for (const record of group) record.issues.push("SHARED_FILE");
  }
  return records;
}
