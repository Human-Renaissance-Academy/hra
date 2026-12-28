/** 아카이브 E2E의 합성 시트·파일입니다. 실제 이름·주소·파일 ID를 넣지 않습니다. */
export const ARCHIVE_ROOT = "synthetic-root-0000";

export const archiveFiles = [
  { id: "synthetic-file-e2e-a", name: "합성 서평 최종.pdf", content: "synthetic final" },
  { id: "synthetic-file-e2e-b", name: "합성 서평 초안.pdf", content: "synthetic draft" },
  { id: "synthetic-file-e2e-c", name: "합성 조별 발표자료.pdf", content: "synthetic group" },
];
const [final, draft, group] = archiveFiles;

const header = [
  "기수",
  "수업일",
  "담당교수",
  "분야",
  "과제명",
  "조",
  "제출자",
  "제출일",
  "버전상태",
  "비고",
  "이메일제목",
  "메일링크",
  "드라이브_파일명",
  "드라이브_링크",
];

function line(values, file) {
  const cells = values.map((value) => ({ formattedValue: value }));
  cells.push({ formattedValue: file?.name ?? "" });
  cells.push(
    file
      ? { formattedValue: "열기", hyperlink: `https://drive.google.com/file/d/${file.id}/view` }
      : { formattedValue: "" },
  );
  return { values: cells };
}

const review = [
  "20기",
  "2025-03-08",
  "가상교수",
  "고전",
  "합성 고전 서평 — 아주 긴 과제명이 좁은 화면에서도 넘치지 않는지 확인하는 항목",
  "개인",
  "가상학생 가",
];

export const archiveSheet = () => [
  { values: header.map((value) => ({ formattedValue: value })) },
  line([...review, "2025-03-10", "최종", "", "합성 메일 1", ""], final),
  line([...review, "2025-03-09", "이전", "", "합성 메일 2", ""], draft),
  line(
    [
      "20기",
      "2025-04-12",
      "가상교수",
      "사례연구",
      "합성 조별 발표",
      "1조",
      "가상 조장",
      "2025-04-13",
      "최종",
      "",
      "합성 메일 3",
      "",
    ],
    group,
  ),
  line([
    "19기",
    "2024-09-07",
    "가상교수",
    "고전",
    "합성 메일 과제",
    "개인",
    "가상 과거학생",
    "2024-09-09",
    "최종",
    "",
    "합성 메일 4",
    "",
  ]),
];
