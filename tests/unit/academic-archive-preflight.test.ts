// @vitest-environment node
/** 사전 점검을 가짜 Google 전송 계층으로 검증합니다. 실제 네트워크를 사용하지 않습니다. */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { ARCHIVE_COLUMNS } from "@/features/academics/archive/contracts";
import type { Transport } from "@/features/academics/archive/google-http";
import { runArchivePreflight, type PreflightEnv } from "@/features/academics/archive/preflight";
import { FILE_A, FILE_B, ROOT, driveUrl } from "../fixtures/academic-archive";

const OUTSIDE = "synthetic-outside-0000";
const SHEET = "synthetic-sheet-0000";
const TOKEN = "synthetic-secret-token";
const env: PreflightEnv = {
  forbidden: [undefined],
  accessToken: TOKEN,
  folderId: ROOT,
  sheetId: SHEET,
  sheetTitle: "synthetic",
  outsideFileId: OUTSIDE,
};

const bodies: Record<string, string> = { [FILE_A]: "content-a", [FILE_B]: "content-b" };
const digest = (algorithm: string, value: string) =>
  createHash(algorithm).update(value).digest("hex");
const meta = (id: string) => ({
  id,
  name: id === FILE_A ? "synthetic-private-name.pdf" : "second.pdf",
  mimeType: "application/pdf",
  size: String(bodies[id].length),
  md5Checksum: digest("md5", bodies[id]),
  sha256Checksum: digest("sha256", bodies[id]),
  parents: [ROOT],
  capabilities: { canDownload: true },
});

interface World {
  revoked?: boolean;
  outsideShared?: boolean;
  chips?: boolean;
  tampered?: boolean;
  multi?: boolean;
}

function google(world: World = {}) {
  const cell = (value: string, extra: object = {}) => ({ formattedValue: value, ...extra });
  const columns = Object.keys(ARCHIVE_COLUMNS);
  const header = { values: Object.values(ARCHIVE_COLUMNS).map((label) => cell(label)) };
  const values: Record<string, object> = {
    cohort: cell("HRA20"),
    submitter:
      world.chips === false
        ? cell("synthetic-student")
        : cell("student@example.invalid", {
            note: "원본 메일 제출자 표시명: 합성학생",
            chipRuns: [{ chip: { personProperties: { email: "student@example.invalid" } } }],
          }),
    fileLink: world.multi
      ? cell([driveUrl(FILE_A), driveUrl(FILE_B)].join("\n"))
      : cell("열기", { hyperlink: driveUrl(FILE_A) }),
    fileName: world.multi ? cell([meta(FILE_A).name, meta(FILE_B).name].join("\n")) : cell(""),
    versionStatus: cell("최종본"),
  };
  const data = { values: columns.map((key) => values[key] ?? {}) };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  return vi.fn<Transport>(async (url) => {
    const parsed = new URL(url);
    const query = parsed.searchParams;
    if (parsed.hostname === "sheets.googleapis.com") {
      if (world.revoked) return json({}, 403);
      const range = query.get("ranges");
      if (!range)
        return json({
          sheets: [
            {
              properties: {
                title: "synthetic",
                gridProperties: { rowCount: 3, columnCount: columns.length },
              },
            },
          ],
        });
      return json({
        sheets: [{ data: [{ rowData: range.endsWith("A1:N2") ? [header, data] : [data] }] }],
      });
    }
    if (query.has("q")) {
      if (world.revoked) return json({ files: [] });
      return query.has("pageToken")
        ? json({ files: [meta(FILE_B)] })
        : json({ files: [meta(FILE_A)], nextPageToken: "p2" });
    }
    const id = parsed.pathname.split("/").at(-1)!;
    if (id === SHEET)
      return json({ id, name: "s", mimeType: "application/vnd.google-apps.spreadsheet" });
    if (id === OUTSIDE && world.outsideShared) return json({ ...meta(FILE_A), id, parents: [] });
    if (world.revoked || !bodies[id]) return json({}, 404);
    if (query.get("alt") === "media")
      return new Response(world.tampered ? "content-X" : bodies[id]);
    return json(meta(id));
  });
}

const run = (world?: World, over: Partial<PreflightEnv> = {}) =>
  runArchivePreflight({ ...env, ...over }, { connect: true, transport: google(world) });

describe("아카이브 실제 연결 사전 점검", () => {
  it("목록·시트·다운로드·범위 밖 거부를 확인하고 식별 정보를 출력하지 않는다", async () => {
    const result = await run();
    expect(result.exitCode).toBe(0);
    const output = result.lines.join("\n");
    expect(output).toContain("check=drive_list status=PASS files=2 pages=2");
    expect(output).toContain(
      "check=sheet_read status=PASS rows=2 ranges=2 chipRows=2 noteRows=2 linked=1 invalidCohort=0",
    );
    expect(output).toContain("check=download_sha256 status=PASS bytes=9 comparedWithLocal=0");
    expect(output).toContain("check=unshared_file_denied status=PASS");
    expect(output).toContain("check=outside_folder_rejected status=PASS");
    expect(output).toContain("preflight=PASS");
    for (const secret of [TOKEN, ROOT, SHEET, OUTSIDE, FILE_A, "@", "합성학생", "private-name"])
      expect(output).not.toContain(secret);
  });

  it("복수 첨부만 있는 시트도 행과 연결된 파일을 구분한다", async () => {
    const result = await run({ multi: true });
    expect(result.exitCode).toBe(0);
    expect(result.lines.join("\n")).toContain("rows=2 ranges=2 chipRows=2 noteRows=2 linked=2");
  });

  it("connect 없이는 네트워크를 쓰지 않고, 배포·DB 설정이나 설정 부족이면 거부한다", async () => {
    const transport = google();
    const idle = await runArchivePreflight(env, { connect: false, transport });
    expect(idle).toMatchObject({ exitCode: 0 });
    expect(idle.lines[0]).toContain("preflight=NOT_CONNECTED configured=1");
    for (const over of [
      { forbidden: [undefined, "1"] },
      { outsideFileId: undefined },
      { accessToken: undefined },
      { clientEmail: "reader@example.invalid", privateKey: "synthetic" },
    ]) {
      const result = await runArchivePreflight({ ...env, ...over }, { connect: true, transport });
      expect(result.exitCode).toBe(2);
    }
    expect(transport).not.toHaveBeenCalled();
  });

  it("공유 해제 뒤 다시 실행하면 목록과 시트 읽기가 실패한다", async () => {
    const result = await run({ revoked: true });
    expect(result.exitCode).toBe(1);
    expect(result.lines).toEqual([
      "check=drive_list status=FAIL code=NOT_ENOUGH_FILES files=0 pages=1 shortcut=0 unsupported=0",
      "check=sheet_read status=FAIL code=PERMISSION_DENIED",
      "check=download_and_scope status=SKIPPED",
      "preflight=FAIL",
    ]);
  });

  it.each<[World, Partial<PreflightEnv>, string]>([
    [{ outsideShared: true }, {}, "check=unshared_file_denied status=FAIL code=ACCESSIBLE"],
    [{ chips: false }, {}, "check=sheet_read status=FAIL code=NO_USER_CHIP"],
    [{ tampered: true }, {}, "check=download_sha256 status=FAIL code=CHANGED"],
    [
      {},
      { expectedSha256: "0".repeat(64) },
      "check=download_sha256 status=FAIL code=EXPECTED_HASH_NOT_LISTED",
    ],
  ])("실패를 고정 코드로 보고한다 %#", async (world, over, line) => {
    const result = await run(world, over);
    expect(result.exitCode).toBe(1);
    expect(result.lines.join("\n")).toContain(line);
  });

  it("로컬에서 계산한 SHA-256의 파일을 대조한다", async () => {
    const result = await run({}, { expectedSha256: digest("sha256", bodies[FILE_B]) });
    expect(result.lines).toContain("check=download_sha256 status=PASS bytes=9 comparedWithLocal=1");
  });

  it("안내용 합성 CSV의 머리글은 필수 열과 일치한다", () => {
    const [header] = readFileSync(
      "docs/developer/academic-drive-archive-preflight-sheet.csv",
      "utf8",
    ).split("\n");
    expect(header.split(",")).toEqual(Object.values(ARCHIVE_COLUMNS));
  });
});
