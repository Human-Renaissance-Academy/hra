/**
 * 실제 Google 연결 사전 점검. 합성 QA 폴더·시트만 읽으며 scripts/ops/academic-archive-preflight.mjs가 호출합니다.
 * connect를 명시하지 않으면 네트워크를 쓰지 않습니다. 배포·DB 설정이 있으면 실행을 거부합니다.
 * 출력에는 검사 이름·고정 코드·개수만 담고 ID·파일명·이름·이메일·토큰·응답 본문은 담지 않습니다.
 */
import { createHash } from "node:crypto";
import { ArchiveError, type ArchiveFile, type RawArchiveRow } from "./contracts";
import { createServiceAccountTokenProvider } from "./google-auth";
import { createGoogleDriveSource } from "./google-drive-provider";
import type { AccessTokenProvider, Transport } from "./google-http";
import { createGoogleSheetsSource } from "./google-sheets-provider";
import { normalizeArchiveRows } from "./metadata-normalizer";

/** 점검에서 내려받는 합성 파일의 크기 상한 */
const MAX_PREFLIGHT_BYTES = 10 * 1024 * 1024;

export interface PreflightEnv {
  /** 하나라도 값이 있으면 운영·DB 환경으로 보고 거부합니다. */
  forbidden: (string | undefined)[];
  accessToken?: string;
  clientEmail?: string;
  privateKey?: string;
  folderId?: string;
  sheetId?: string;
  sheetTitle?: string;
  /** 점검 계정에 공유하지 않은 합성 파일의 ID */
  outsideFileId?: string;
  /** 선택: 합성 파일 원본을 로컬에서 계산한 SHA-256 */
  expectedSha256?: string;
}

export interface PreflightResult {
  /** 0 통과, 1 검사 실패, 2 실행 거부·설정 부족 */
  exitCode: 0 | 1 | 2;
  lines: string[];
}

type Counts = Record<string, number>;

class CheckFailure extends Error {
  constructor(
    readonly code: string,
    readonly counts: Counts = {},
  ) {
    super(code);
  }
}

export async function runArchivePreflight(
  env: PreflightEnv,
  options: { connect: boolean; transport?: Transport },
): Promise<PreflightResult> {
  if (env.forbidden.some(Boolean))
    return { exitCode: 2, lines: ["preflight=REFUSED code=DEPLOY_OR_DATABASE_ENV"] };

  const hasToken = Boolean(env.accessToken);
  const hasKey = Boolean(env.clientEmail && env.privateKey);
  const { folderId, sheetId, sheetTitle, outsideFileId } = env;
  const ready = hasToken !== hasKey && folderId && sheetId && sheetTitle && outsideFileId;
  const settings = `token=${Number(hasToken)} key=${Number(hasKey)} folder=${Number(Boolean(folderId))} sheet=${Number(Boolean(sheetId))} tab=${Number(Boolean(sheetTitle))} outside=${Number(Boolean(outsideFileId))}`;
  if (!options.connect)
    return {
      exitCode: 0,
      lines: [`preflight=NOT_CONNECTED configured=${Number(Boolean(ready))} ${settings}`],
    };
  if (!ready) return { exitCode: 2, lines: [`preflight=REFUSED code=CONFIG ${settings}`] };

  const tokens: AccessTokenProvider = env.accessToken
    ? { getAccessToken: async () => env.accessToken! }
    : createServiceAccountTokenProvider(
        { clientEmail: env.clientEmail!, privateKey: env.privateKey!.replaceAll("\\n", "\n") },
        { transport: options.transport },
      );
  let listPages = 0;
  let sheetRanges = 0;
  const base = options.transport ?? fetch;
  const transport: Transport = (url, init) => {
    const query = new URL(url).searchParams;
    if (query.has("q")) listPages++;
    if (query.has("ranges")) sheetRanges++;
    return base(url, init);
  };
  const http = { tokens, transport };
  const drive = createGoogleDriveSource({ ...http, rootFolderId: folderId, pageSize: 1 });
  const sheet = createGoogleSheetsSource({
    ...http,
    spreadsheetId: sheetId,
    sheetTitle,
    pageRows: 2,
  });

  const lines: string[] = [];
  let failed = false;
  async function check(name: string, run: () => Promise<Counts>): Promise<boolean> {
    let status = "PASS";
    let code = "";
    let counts: Counts = {};
    try {
      counts = await run();
    } catch (error) {
      status = "FAIL";
      failed = true;
      if (error instanceof CheckFailure) counts = error.counts;
      code =
        error instanceof CheckFailure || error instanceof ArchiveError ? error.code : "UNEXPECTED";
    }
    const detail = Object.entries(counts).map(([key, value]) => ` ${key}=${value}`);
    lines.push(`check=${name} status=${status}${code ? ` code=${code}` : ""}${detail.join("")}`);
    return status === "PASS";
  }

  let files: ArchiveFile[] = [];
  const listed = await check("drive_list", async () => {
    const listing = await drive.listFiles();
    files = listing.files;
    const counts = { files: files.length, pages: listPages, ...listing.skipped };
    // 파일 2개 이상이어야 pageToken 처리가 실제로 확인됩니다. 공유를 해제하면 빈 목록이 됩니다.
    if (files.length < 2 || listPages < 2) throw new CheckFailure("NOT_ENOUGH_FILES", counts);
    return counts;
  });

  let linked = new Set<string>();
  await check("sheet_read", async () => {
    const rows: RawArchiveRow[] = await sheet.readRows();
    const records = normalizeArchiveRows(rows, files);
    linked = new Set(records.flatMap((record) => record.driveFileId ?? []));
    const chips = rows.filter((row) => row.cells.submitter.people.length > 0);
    const counts = {
      rows: rows.length,
      ranges: sheetRanges,
      chipRows: chips.length,
      noteRows: chips.filter((row) => row.cells.submitter.note.trim()).length,
      linked: files.filter((file) => linked.has(file.fileId)).length,
      invalidCohort: records.filter((record) => record.cohort === null).length,
    };
    if (!counts.chipRows) throw new CheckFailure("NO_USER_CHIP", counts);
    if (!counts.noteRows) throw new CheckFailure("NO_CHIP_NOTE", counts);
    if (!counts.linked) throw new CheckFailure("NO_LINKED_FILE", counts);
    return counts;
  });

  if (listed) {
    await check("download_sha256", async () => {
      const expected = env.expectedSha256?.trim().toLowerCase();
      const file = expected
        ? files.find((item) => item.sha256?.toLowerCase() === expected)
        : (files.find((item) => linked.has(item.fileId)) ?? files[0]);
      if (!file) throw new CheckFailure("EXPECTED_HASH_NOT_LISTED");
      if (!file.sha256) throw new CheckFailure("NO_SHA256");
      const { stream } = await drive.openFile(file.fileId, {
        maxBytes: MAX_PREFLIGHT_BYTES,
        expected: file,
      });
      const hash = createHash("sha256");
      let bytes = 0;
      const reader = stream.getReader();
      for (let next = await reader.read(); !next.done; next = await reader.read()) {
        hash.update(next.value);
        bytes += next.value.byteLength;
      }
      if (hash.digest("hex") !== file.sha256.toLowerCase()) throw new CheckFailure("MISMATCH");
      return { bytes, comparedWithLocal: Number(Boolean(expected)) };
    });

    // 공유하지 않은 파일은 앱의 폴더 검사 이전에 Google이 거부해야 합니다.
    await check("unshared_file_denied", async () => {
      try {
        await drive.getFile(outsideFileId);
      } catch (error) {
        if (!(error instanceof ArchiveError)) throw error;
        if (error.code === "NOT_FOUND" || error.code === "PERMISSION_DENIED") return {};
        // 아래 코드는 메타데이터를 받았다는 뜻이므로 Google은 접근을 허용한 것입니다.
        if (!["OUTSIDE_FOLDER", "SHORTCUT_REJECTED", "UNSUPPORTED_TYPE"].includes(error.code))
          throw error;
      }
      throw new CheckFailure("ACCESSIBLE");
    });

    // 계정이 읽을 수 있어도 승인 폴더 밖(관리 시트)이면 앱이 거부해야 합니다.
    await check("outside_folder_rejected", async () => {
      try {
        await drive.getFile(sheetId);
      } catch (error) {
        if (error instanceof ArchiveError && error.code === "OUTSIDE_FOLDER") return {};
        throw error;
      }
      throw new CheckFailure("ACCEPTED");
    });
  } else {
    lines.push("check=download_and_scope status=SKIPPED");
  }

  lines.push(`preflight=${failed ? "FAIL" : "PASS"}`);
  return { exitCode: failed ? 1 : 0, lines };
}
