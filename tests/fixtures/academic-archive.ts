/** Drive 아카이브 시험용 합성 데이터. 실제 이름·주소·파일 ID를 넣지 않습니다. */
import {
  ARCHIVE_COLUMNS,
  EMPTY_CELL,
  type ArchiveColumn,
  type RawArchiveRow,
  type RawCell,
} from "@/features/academics/archive/contracts";

export const FILE_A = "synthetic-file-aaaa";
export const FILE_B = "synthetic-file-bbbb";
export const ROOT = "synthetic-root-0000";
export const SUB = "synthetic-folder-111";
export const driveUrl = (id: string) => `https://drive.google.com/file/d/${id}/view`;

export const cell = (value: string | Partial<RawCell>): RawCell =>
  typeof value === "string" ? { ...EMPTY_CELL, text: value } : { ...EMPTY_CELL, ...value };

export function row(
  overrides: Partial<Record<ArchiveColumn, string | Partial<RawCell>>> = {},
  rowNumber = 2,
): RawArchiveRow {
  const base: Record<ArchiveColumn, string | Partial<RawCell>> = {
    cohort: "18기",
    classDate: "2025-03-08",
    professor: "가상교수",
    field: "고전",
    assignmentTitle: "합성 과제",
    group: "개인",
    submitter: "가상학생",
    submittedAt: "2025-03-10 오후 3:05",
    versionStatus: "최종",
    note: "",
    emailSubject: "합성 제목",
    messageLink: "",
    fileName: "synthetic.pdf",
    fileLink: { text: "열기", links: [driveUrl(FILE_A)] },
  };
  const merged = { ...base, ...overrides };
  return {
    rowNumber,
    cells: Object.fromEntries(
      Object.keys(ARCHIVE_COLUMNS).map((key) => [key, cell(merged[key as ArchiveColumn])]),
    ) as Record<ArchiveColumn, RawCell>,
  };
}
