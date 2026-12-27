/**
 * 시험·합성 환경용 메모리 공급자. 실제 Google에 접속하지 않으며 운영 코드에서 선택하지 않습니다.
 * 파일 삭제·변경·권한 철회는 files 맵을 바꿔 재현합니다.
 */
import { createHash } from "node:crypto";
import type { ArchiveProvider } from "./archive-provider";
import { ArchiveError, type ArchiveFile, type RawArchiveRow } from "./contracts";

export interface FakeArchiveFile {
  name: string;
  content: string;
  mimeType?: string;
  revision?: string;
  revoked?: boolean;
}

export function createFakeArchiveProvider(seed: {
  rows?: RawArchiveRow[];
  files?: Record<string, FakeArchiveFile>;
}): ArchiveProvider & { rows: RawArchiveRow[]; files: Map<string, FakeArchiveFile> } {
  const rows = [...(seed.rows ?? [])];
  const files = new Map(Object.entries(seed.files ?? {}));

  function describe(fileId: string): ArchiveFile {
    const file = files.get(fileId);
    if (!file) throw new ArchiveError("NOT_FOUND");
    if (file.revoked) throw new ArchiveError("PERMISSION_DENIED");
    const bytes = Buffer.from(file.content);
    return {
      fileId,
      name: file.name,
      mimeType: file.mimeType ?? "application/pdf",
      sizeBytes: bytes.byteLength,
      md5: createHash("md5").update(bytes).digest("hex"),
      sha256: createHash("sha256").update(bytes).digest("hex"),
      headRevisionId: file.revision ?? "1",
      modifiedTime: null,
      canDownload: true,
    };
  }

  return {
    rows,
    files,
    async readRows() {
      return structuredClone(rows);
    },
    async listFiles() {
      return {
        files: [...files].filter(([, file]) => !file.revoked).map(([id]) => describe(id)),
        skipped: { shortcut: 0, unsupported: 0 },
      };
    },
    async getFile(fileId) {
      return describe(fileId);
    },
    async openFile(fileId, options = {}) {
      const file = describe(fileId);
      if (options.maxBytes !== undefined && file.sizeBytes > options.maxBytes)
        throw new ArchiveError("TOO_LARGE");
      const { md5, sha256, headRevisionId } = options.expected ?? {};
      if (
        (md5 && md5 !== file.md5) ||
        (sha256 && sha256 !== file.sha256) ||
        (headRevisionId && headRevisionId !== file.headRevisionId)
      )
        throw new ArchiveError("CHANGED");
      const bytes = new TextEncoder().encode(files.get(fileId)!.content);
      return {
        file,
        stream: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(bytes);
            controller.close();
          },
        }),
      };
    },
  };
}
