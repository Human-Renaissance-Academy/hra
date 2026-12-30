/**
 * 아카이브 E2E의 격리 서버에만 NODE_OPTIONS --import로 로드하는 가짜 Google 전송 계층입니다.
 * 운영 코드에는 가짜 공급자를 고르는 설정이 없습니다. 실제 Google 공급자의 HTTP 요청을 여기서
 * 합성 응답으로 바꾸며, 이 파일은 격리 QA 클러스터 표식이 없으면 실행을 거부합니다.
 */
import { createHash, generateKeyPairSync } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createPsqlTransport } from "./neon-psql-transport.mjs";
import { ARCHIVE_ROOT, archiveFiles, archiveSheet } from "./qa-archive-data.mjs";

// 격리 클러스터의 표식·소켓이 없으면 여기서 실패합니다(배포 환경에서는 켤 수 없음).
createPsqlTransport(process.env);
if (process.env.VERCEL || process.env.VERCEL_ENV) throw new Error("QA_ARCHIVE_SCOPE");

const control = join(process.env.HRA_RESOURCE_QA_ROOT, "archive-control.json");
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
Object.assign(process.env, {
  ACADEMIC_ARCHIVE_GOOGLE_CLIENT_EMAIL: "archive@qa.invalid",
  ACADEMIC_ARCHIVE_GOOGLE_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" }),
  ACADEMIC_ARCHIVE_DRIVE_FOLDER_ID: ARCHIVE_ROOT,
  ACADEMIC_ARCHIVE_SHEET_ID: "synthetic-sheet-0000",
  ACADEMIC_ARCHIVE_SHEET_TITLE: "synthetic",
});

/** 시험이 바꾸는 상태: 기능 플래그, 운영자의 계획 승인, 원본 변경 */
let state = {};
function refresh() {
  try {
    state = existsSync(control) ? JSON.parse(readFileSync(control, "utf8")) : {};
  } catch {
    return; // 쓰는 중이면 다음 주기에 다시 읽습니다.
  }
  process.env.ACADEMIC_ARCHIVE_ENABLED = state.enabled ? "true" : "false";
  process.env.ACADEMIC_ARCHIVE_STUDENT_ENABLED = state.studentPortal ? "true" : "false";
  process.env.ACADEMIC_FACULTY_REVIEW_ENABLED = "true";
  process.env.ACADEMIC_ARCHIVE_FACULTY_ENABLED = state.facultyPortal ? "true" : "false";
  process.env.ACADEMIC_ARCHIVE_APPLY_ENABLED = state.approvedPlanHash ? "true" : "false";
  process.env.ACADEMIC_ARCHIVE_APPROVED_PLAN_HASH = state.approvedPlanHash ?? "";
}
refresh();
setInterval(refresh, 100).unref();

function driveItem(file) {
  const content = state.changed === file.id ? `${file.content} v2` : file.content;
  return {
    id: file.id,
    name: file.name,
    mimeType: "application/pdf",
    size: String(Buffer.byteLength(content)),
    md5Checksum: createHash("md5").update(content).digest("hex"),
    headRevisionId: state.changed === file.id ? "2" : "1",
    parents: [ARCHIVE_ROOT],
    capabilities: { canDownload: true },
  };
}

function google(url) {
  if (url.host === "oauth2.googleapis.com") {
    return Response.json({ access_token: "qa-archive", expires_in: 3600 });
  }
  if (url.host === "sheets.googleapis.com") {
    const rows = archiveSheet();
    if (!url.searchParams.get("ranges")) {
      const gridProperties = { rowCount: rows.length, columnCount: rows[0].values.length };
      return Response.json({ sheets: [{ properties: { title: "synthetic", gridProperties } }] });
    }
    return Response.json({ sheets: [{ data: [{ rowData: rows }] }] });
  }
  const id = url.pathname.split("/")[4];
  if (!id) return Response.json({ files: archiveFiles.map(driveItem) });
  const file = archiveFiles.find((item) => item.id === id);
  if (!file || state.removed === id) return new Response("{}", { status: 404 });
  if (url.searchParams.get("alt") !== "media") return Response.json(driveItem(file));
  return new Response(state.changed === id ? `${file.content} v2` : file.content);
}

const hosts = new Set(["oauth2.googleapis.com", "sheets.googleapis.com", "www.googleapis.com"]);
const next = globalThis.fetch;
globalThis.fetch = async (input, options) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  return hosts.has(url.hostname) ? google(url) : next(input, options);
};
