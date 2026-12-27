/**
 * 과거 과제 아카이브의 실제 Google 연결 사전 점검(#164). 운영자 로컬에서만 실행합니다.
 *
 * 사용: node scripts/ops/academic-archive-preflight.mjs [--connect]
 *   --connect가 없으면 설정 유무만 출력하고 네트워크를 쓰지 않습니다.
 * 절차: docs/developer/academic-drive-archive.md의 '실제 연결 사전 점검'
 * .env 파일을 읽지 않으며 결과에는 코드와 개수만 출력합니다.
 */
import { registerTypeScriptLoader } from "../_lib/ts-source-loader.mjs";

const args = process.argv.slice(2);
if (args.some((arg) => arg !== "--connect")) {
  console.error("사용법: node scripts/ops/academic-archive-preflight.mjs [--connect]");
  process.exitCode = 2;
} else {
  registerTypeScriptLoader();
  const source = new URL("../../src/features/academics/archive/preflight.ts", import.meta.url);
  const { runArchivePreflight } = await import(source.href);
  const result = await runArchivePreflight(
    {
      forbidden: [
        process.env.VERCEL,
        process.env.VERCEL_ENV,
        process.env.DATABASE_URL,
        process.env.HRA_TEST_DATABASE_URL,
      ],
      accessToken: process.env.HRA_ARCHIVE_PREFLIGHT_ACCESS_TOKEN,
      clientEmail: process.env.HRA_ARCHIVE_PREFLIGHT_CLIENT_EMAIL,
      privateKey: process.env.HRA_ARCHIVE_PREFLIGHT_PRIVATE_KEY,
      folderId: process.env.HRA_ARCHIVE_PREFLIGHT_FOLDER_ID,
      sheetId: process.env.HRA_ARCHIVE_PREFLIGHT_SHEET_ID,
      sheetTitle: process.env.HRA_ARCHIVE_PREFLIGHT_SHEET_TITLE,
      outsideFileId: process.env.HRA_ARCHIVE_PREFLIGHT_OUTSIDE_FILE_ID,
      expectedSha256: process.env.HRA_ARCHIVE_PREFLIGHT_EXPECTED_SHA256,
    },
    { connect: args.includes("--connect") },
  );
  for (const line of result.lines) console.log(line);
  process.exitCode = result.exitCode;
}
