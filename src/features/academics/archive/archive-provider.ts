/**
 * 아카이브 원본 공급자 계약. 읽기만 제공하며 쓰기·삭제·공유 변경 메서드는 두지 않습니다.
 * 실제(Google)와 가짜 공급자가 같은 계약을 구현하고, 이후 동기화·다운로드 서비스는 이 계약만 씁니다.
 * 입력은 파일 ID뿐이며 임의 URL을 받지 않습니다. 호출 전 객체 인가는 상위 서비스의 책임입니다.
 */
import type { ArchiveFile, RawArchiveRow } from "./contracts";

export interface ArchiveListing {
  files: ArchiveFile[];
  /** 바로가기 등 제공 대상에서 제외한 항목의 개수 */
  skipped: { shortcut: number; unsupported: number };
}

export interface OpenFileOptions {
  signal?: AbortSignal;
  /** 이 크기를 넘으면 본문 요청 없이 거부합니다. */
  maxBytes?: number;
  /** 연결 승인 당시의 버전. 현재 파일과 다르면 CHANGED입니다. */
  expected?: { md5?: string | null; sha256?: string | null; headRevisionId?: string | null };
}

export interface OpenedFile {
  file: ArchiveFile;
  /** 전체를 메모리에 올리지 않는 스트림. 크기·해시 불일치와 중단은 오류로 끝납니다. */
  stream: ReadableStream<Uint8Array>;
}

export interface ArchiveSheetSource {
  /** 전부 읽거나 실패합니다. 부분 결과는 돌려주지 않습니다. */
  readRows(signal?: AbortSignal): Promise<RawArchiveRow[]>;
}

export interface ArchiveFileSource {
  listFiles(signal?: AbortSignal): Promise<ArchiveListing>;
  getFile(fileId: string, signal?: AbortSignal): Promise<ArchiveFile>;
  openFile(fileId: string, options?: OpenFileOptions): Promise<OpenedFile>;
}

export type ArchiveProvider = ArchiveSheetSource & ArchiveFileSource;

export function combineArchiveSources(
  sheet: ArchiveSheetSource,
  files: ArchiveFileSource,
): ArchiveProvider {
  return {
    readRows: (signal) => sheet.readRows(signal),
    listFiles: (signal) => files.listFiles(signal),
    getFile: (fileId, signal) => files.getFile(fileId, signal),
    openFile: (fileId, options) => files.openFile(fileId, options),
  };
}
