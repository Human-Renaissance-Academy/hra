/**
 * 비공개 서버 설정으로만 실제 Google 공급자를 구성합니다. 로그인용 OAuth 자격증명은 쓰지 않습니다.
 * 설정이 하나라도 없으면 접속하지 않고 NOT_CONFIGURED입니다.
 */
import "server-only";
import { createHash } from "node:crypto";
import { combineArchiveSources, type ArchiveProvider } from "./archive-provider";
import { ArchiveServiceError } from "./authorization";
import { createServiceAccountTokenProvider } from "./google-auth";
import { createGoogleDriveSource } from "./google-drive-provider";
import { createGoogleSheetsSource } from "./google-sheets-provider";

/** 서버가 고른 원본. synthetic은 가짜 공급자를 쓰는 시험·합성 환경만 true로 둡니다. */
export interface ArchiveSource {
  provider: ArchiveProvider;
  /** 동기화 비교 범위(archiveSourceScope). 이 원본의 저장 항목만 갱신·누락 처리합니다. */
  scope: string;
  synthetic: boolean;
}

/** 관리 시트 문서·탭 하나가 원본 하나입니다. 식별자 원문은 저장하지 않습니다. */
export function archiveSourceScope(spreadsheetId: string, sheetTitle: string): string {
  return createHash("sha256")
    .update(JSON.stringify([spreadsheetId, sheetTitle]))
    .digest("hex");
}

export function getConfiguredArchiveSource(): ArchiveSource {
  const clientEmail = process.env.ACADEMIC_ARCHIVE_GOOGLE_CLIENT_EMAIL;
  const privateKey = process.env.ACADEMIC_ARCHIVE_GOOGLE_PRIVATE_KEY?.replaceAll("\\n", "\n");
  const rootFolderId = process.env.ACADEMIC_ARCHIVE_DRIVE_FOLDER_ID;
  const spreadsheetId = process.env.ACADEMIC_ARCHIVE_SHEET_ID;
  const sheetTitle = process.env.ACADEMIC_ARCHIVE_SHEET_TITLE;
  if (!clientEmail || !privateKey || !rootFolderId || !spreadsheetId || !sheetTitle) {
    throw new ArchiveServiceError("NOT_CONFIGURED");
  }
  const tokens = createServiceAccountTokenProvider({ clientEmail, privateKey });
  return {
    synthetic: false,
    scope: archiveSourceScope(spreadsheetId, sheetTitle),
    provider: combineArchiveSources(
      createGoogleSheetsSource({ tokens, spreadsheetId, sheetTitle }),
      createGoogleDriveSource({ tokens, rootFolderId }),
    ),
  };
}
