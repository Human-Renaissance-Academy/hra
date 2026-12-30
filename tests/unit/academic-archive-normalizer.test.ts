// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  normalizeArchiveRows,
  parseDriveFileId,
  parseSheetDate,
} from "@/features/academics/archive/metadata-normalizer";
import { createFakeArchiveProvider } from "@/features/academics/archive/fake-provider";
import { FILE_A, FILE_B, cell, driveUrl, row } from "../fixtures/academic-archive";

const one = (overrides: Parameters<typeof row>[0]) => normalizeArchiveRows([row(overrides)])[0];

describe("아카이브 메타데이터 정규화", () => {
  it("일반 문자열 제출자와 수업일·제출일을 분리해 보존한다", () => {
    expect(one({})).toMatchObject({
      cohort: 18,
      classDate: "2025-03-08",
      submittedDate: "2025-03-10",
      submittedTime: "15:05",
      submitters: [{ email: null, label: "가상학생" }],
      unit: "INDIVIDUAL",
      versionStatus: "FINAL",
      availability: "DRIVE",
      driveFileId: FILE_A,
      issues: [],
    });
  });

  it("사용자 칩 이메일을 보존하고 메모 표시명 차이를 표시한다", () => {
    const record = one({
      submitter: { text: "Nickname", note: "가상학생", people: ["Student@Example.invalid"] },
    });
    expect(record.submitters).toEqual([{ email: "student@example.invalid", label: "가상학생" }]);
    expect(record.issues).toContain("SUBMITTER_LABEL_MISMATCH");
  });

  it("여러 칩과 조 미상은 추정하지 않는다", () => {
    const record = one({
      group: "",
      submitter: { people: ["a@example.invalid", "b@example.invalid"] },
    });
    expect(record.unit).toBe("UNKNOWN");
    expect(record.issues).toEqual(expect.arrayContaining(["MULTIPLE_SUBMITTERS", "UNIT_UNKNOWN"]));
    for (const group of ["2조", "3", "A조", "조별", "1, 2조"])
      expect(one({ group }).unit).toBe("GROUP");
  });

  it.each(["-", "없음", "X", "미정", "해당없음", "?", "확인 필요"])(
    "알 수 없는 조 표기 %s는 조별로 보지 않는다",
    (group) => {
      const record = one({ group });
      expect(record.unit).toBe("UNKNOWN");
      expect(record.issues).toContain("UNIT_UNKNOWN");
    },
  );

  it.each(["16", "16기", "HRA16", "HRA20", "HRA 18", "HRA-19기"])(
    "기수 표기 %s를 읽는다",
    (text) => {
      const record = one({ cohort: text });
      expect(record.cohort).toBe(Number(/\d+/.exec(text)![0]));
      expect(record.issues).not.toContain("INVALID_COHORT");
    },
  );

  it.each(["HR20", "XHRA20", "HRA", "HRA0", "HRA020", "HRA200", "ABC18", "0기", "18-19", "HRA20A"])(
    "기수 표기 %s는 거부한다",
    (text) => {
      const record = one({ cohort: text });
      expect(record.cohort).toBeNull();
      expect(record.issues).toContain("INVALID_COHORT");
    },
  );

  it("대용량 상태는 별도 관리·만료로 구분하고 최종본으로 추정하지 않는다", () => {
    const valid = one({ versionStatus: "대용량유효", fileLink: "" });
    const expired = one({ versionStatus: "대용량만료", fileLink: "" });
    for (const record of [valid, expired])
      expect(record).toMatchObject({
        versionStatus: "UNKNOWN",
        availability: "SEPARATE_STORAGE",
        driveFileId: null,
      });
    expect(valid.issues).not.toContain("SEPARATE_STORAGE_EXPIRED");
    expect(expired.issues).toContain("SEPARATE_STORAGE_EXPIRED");
    expect(expired.sourceKey).toBe(valid.sourceKey);
    expect(expired.contentHash).not.toBe(valid.contentHash);
    // 원본을 Drive로 옮겨 둔 행은 만료 표기가 있어도 Drive 파일을 씁니다.
    const kept = one({ versionStatus: "대용량만료" });
    expect(kept).toMatchObject({ versionStatus: "UNKNOWN", availability: "DRIVE" });
    expect(kept.issues).not.toContain("SEPARATE_STORAGE_EXPIRED");
  });

  it("칩 메모의 안내 접두사를 제거하고 실제 불일치만 표시한다", () => {
    const email = "student@example.invalid";
    const submitter = (text: string, note: string) =>
      one({ submitter: { text, note, people: [email] } });
    const note = "원본 메일 제출자 표시명: 합성학생";
    for (const text of [email, "Student@Example.invalid", "@", "합성학생"]) {
      const record = submitter(text, note);
      expect(record.submitters).toEqual([{ email, label: "합성학생" }]);
      expect(record.issues).not.toContain("SUBMITTER_LABEL_MISMATCH");
    }
    expect(submitter(email, "").submitters).toEqual([{ email, label: "" }]);
    for (const text of ["다른학생", "other@example.invalid"])
      expect(submitter(text, note).issues).toContain("SUBMITTER_LABEL_MISMATCH");
    const many = one({
      submitter: { note, people: [email, "other@example.invalid"] },
    });
    expect(many.issues).toContain("MULTIPLE_SUBMITTERS");
    expect(many.issues).not.toContain("SUBMITTER_LABEL_MISMATCH");
  });

  it("문서 형식 링크, 복수 파일 링크, 빈 메일 표기를 구분한다", () => {
    const docs = `https://docs.google.com/document/d/${FILE_A}/edit`;
    expect(one({ fileLink: { links: [docs] } })).toMatchObject({
      availability: "EXTERNAL_LINK",
      driveFileId: null,
    });
    expect(one({ fileLink: { links: [`${docs}?rtpof=true`] } }).driveFileId).toBe(FILE_A);
    const many = one({
      versionStatus: "이전",
      fileLink: { links: [driveUrl(FILE_A), driveUrl(FILE_B)] },
    });
    expect(many).toMatchObject({ availability: "MISSING", driveFileId: null });
    expect(many.issues).toEqual(["MULTIPLE_FILE_LINKS"]);
    expect(one({ fileLink: "-", emailSubject: "-", messageLink: "없음" })).toMatchObject({
      availability: "MISSING",
      hasMailReference: false,
    });
  });

  it.each<[string, Parameters<typeof row>[0], string]>([
    ["PREVIOUS_WITHOUT_FILE", { versionStatus: "이전", fileLink: "" }, "MAIL_ONLY"],
    ["NO_DRIVE_FILE", { fileLink: "", note: "대용량 별도 관리" }, "SEPARATE_STORAGE"],
    ["NO_DRIVE_FILE", { fileLink: "", emailSubject: "" }, "MISSING"],
    [
      "EXTERNAL_LINK",
      { fileLink: { links: ["https://files.example.invalid/a"] } },
      "EXTERNAL_LINK",
    ],
  ])("%s: 원본 없는 행의 사유를 구분한다", (issue, overrides, availability) => {
    const record = one(overrides);
    expect(record.issues).toContain(issue);
    expect(record.availability).toBe(availability);
    expect(record.driveFileId).toBeNull();
  });

  it("출처 키는 행 순서·버전상태 변경에 유지되고 내용 해시는 바뀐다", () => {
    const first = normalizeArchiveRows([row({}, 2)])[0];
    const moved = normalizeArchiveRows([row({ versionStatus: "이전" }, 90)])[0];
    expect(moved.sourceKey).toBe(first.sourceKey);
    expect(moved.contentHash).not.toBe(first.contentHash);
  });

  it("완전 중복, 같은 이름의 다른 파일, 파일 공유를 표시한다", () => {
    const duplicated = normalizeArchiveRows([row({}, 2), row({}, 3)]);
    expect(duplicated.every((r) => r.issues.includes("DUPLICATE_ROW"))).toBe(true);
    const collided = normalizeArchiveRows([
      row(),
      row({ fileLink: { links: [driveUrl(FILE_B)] } }, 3),
    ]);
    expect(collided.every((r) => r.issues.includes("SOURCE_KEY_COLLISION"))).toBe(true);
    const shared = normalizeArchiveRows([row(), row({ submitter: "다른학생" }, 3)]);
    expect(shared.every((r) => r.issues.includes("SHARED_FILE"))).toBe(true);
  });

  it("빈 행은 버리고 날짜 일련번호를 해석하며 없는 날짜는 거부한다", () => {
    const empty = row();
    for (const key of Object.keys(empty.cells) as (keyof typeof empty.cells)[])
      empty.cells[key] = cell("");
    expect(normalizeArchiveRows([empty])).toEqual([]);
    expect(parseSheetDate(cell({ number: 45724.5 }))).toEqual({
      date: "2025-03-08",
      time: "12:00",
    });
    expect(parseSheetDate(cell("2025-02-30"))).toBeNull();
  });

  it("Google 파일 URL만 ID로 인정한다", () => {
    expect(parseDriveFileId(`https://drive.google.com/open?id=${FILE_A}`)).toBe(FILE_A);
    expect(parseDriveFileId(`https://docs.google.com/document/d/${FILE_A}/edit`)).toBe(FILE_A);
    for (const url of [
      `http://drive.google.com/file/d/${FILE_A}`,
      `https://drive.google.com.example.invalid/file/d/${FILE_A}`,
      `https://drive.google.com/drive/folders/${FILE_A}`,
      `https://www.google.com/url?q=${driveUrl(FILE_A)}`,
      FILE_A,
    ])
      expect(parseDriveFileId(url)).toBeNull();
  });
});

describe("가짜 공급자", () => {
  it("같은 이름·크기의 다른 내용을 해시로 구분하고 삭제·철회·변경을 재현한다", async () => {
    const provider = createFakeArchiveProvider({
      files: {
        [FILE_A]: { name: "same.pdf", content: "aaaa" },
        [FILE_B]: { name: "same.pdf", content: "bbbb" },
      },
    });
    const [a, b] = (await provider.listFiles()).files;
    expect([a.name, a.sizeBytes]).toEqual([b.name, b.sizeBytes]);
    expect(a.md5).not.toBe(b.md5);
    await expect(provider.openFile(FILE_A, { expected: { md5: b.md5 } })).rejects.toMatchObject({
      code: "CHANGED",
    });
    provider.files.get(FILE_A)!.revoked = true;
    await expect(provider.getFile(FILE_A)).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    provider.files.delete(FILE_B);
    await expect(provider.getFile(FILE_B)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

it("실제 폴더의 파일명과 한 줄씩 일치하는 최종본만 파일별로 검토한다", () => {
  const names = ["보고서.hwp", "발표.pdf"];
  const links = [driveUrl(FILE_A), driveUrl(FILE_B)].map((url) => url + "?usp=drivesdk");
  const files = [FILE_A, FILE_B].map((fileId, i) => ({ fileId, name: names[i] }));
  const read = (labels: string[], urls: string[]) =>
    normalizeArchiveRows([row({ fileName: labels.join("\n"), fileLink: urls.join("\n") })], files);
  const records = read(names, links);
  expect(records.map((r) => r.driveFileId)).toEqual([FILE_A, FILE_B]);
  expect(records.every((r) => r.issues.includes("MULTIPLE_FILE_LINKS"))).toBe(true);
  expect(read(names.toReversed(), links.toReversed()).toReversed()).toEqual(records);
  for (const result of [
    read(names.toReversed(), links),
    read(names, [links[0], links[0]]),
    read(names, [links[0], "https://example.invalid/b"]),
    read([names[0]], links),
  ]) {
    expect(result).toHaveLength(1);
    expect(result[0].driveFileId).toBeNull();
  }
});
