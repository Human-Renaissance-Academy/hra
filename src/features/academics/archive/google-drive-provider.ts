/**
 * 승인 폴더 안의 파일만 읽는 Drive 읽기 전용 공급자.
 * 매 요청마다 메타데이터와 상위 폴더를 다시 확인하며(이동·삭제·권한 철회 반영),
 * 바로가기·Google 문서 형식·폴더 밖 파일·redirect를 거부하고 원본을 스트리밍합니다.
 */
import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod/v4";
import type { ArchiveFileSource, ArchiveListing, OpenFileOptions } from "./archive-provider";
import { ArchiveError, type ArchiveFile } from "./contracts";
import { googleJson, googleRequest, type GoogleHttpOptions } from "./google-http";
import { DRIVE_FILE_ID } from "./metadata-normalizer";

const FOLDER = "application/vnd.google-apps.folder";
const SHORTCUT = "application/vnd.google-apps.shortcut";
const API = "https://www.googleapis.com/drive/v3/files";
const FIELDS =
  "id,name,mimeType,size,md5Checksum,sha256Checksum,headRevisionId,modifiedTime,parents,trashed,capabilities(canDownload)";
export const DEFAULT_MAX_DOWNLOAD_BYTES = 200 * 1024 * 1024;

const itemSchema = z.object({
  id: z.string().regex(DRIVE_FILE_ID),
  name: z.string(),
  mimeType: z.string(),
  size: z.string().regex(/^\d+$/).optional(),
  md5Checksum: z.string().optional(),
  sha256Checksum: z.string().optional(),
  headRevisionId: z.string().optional(),
  modifiedTime: z.string().optional(),
  parents: z.array(z.string()).optional(),
  trashed: z.boolean().optional(),
  capabilities: z.object({ canDownload: z.boolean().optional() }).optional(),
});
type DriveItem = z.infer<typeof itemSchema>;
const pageSchema = z.object({
  nextPageToken: z.string().optional(),
  files: z.array(itemSchema),
});

/** 휴지통·바로가기·크기 없는 형식을 거부하고 공용 메타데이터로 바꿉니다. */
function toFile(item: DriveItem): ArchiveFile {
  if (item.trashed) throw new ArchiveError("NOT_FOUND");
  if (item.mimeType === SHORTCUT) throw new ArchiveError("SHORTCUT_REJECTED");
  if (item.mimeType.startsWith("application/vnd.google-apps.") || item.size === undefined)
    throw new ArchiveError("UNSUPPORTED_TYPE");
  return {
    fileId: item.id,
    name: item.name,
    mimeType: item.mimeType,
    sizeBytes: Number(item.size),
    md5: item.md5Checksum ?? null,
    sha256: item.sha256Checksum ?? null,
    headRevisionId: item.headRevisionId ?? null,
    modifiedTime: item.modifiedTime ?? null,
    canDownload: item.capabilities?.canDownload === true,
  };
}

/** 크기·MD5를 확인하며 그대로 전달합니다. 청크 대기 시간이 넘거나 중단되면 원본 연결도 취소합니다. */
function verifiedStream(
  source: ReadableStream<Uint8Array>,
  file: ArchiveFile,
  idleMs: number,
  signal?: AbortSignal,
): ReadableStream<Uint8Array> {
  const reader = source.getReader();
  const md5 = file.md5 ? createHash("md5") : null;
  let received = 0;
  const stop = () => reader.cancel().catch(() => undefined);

  function read() {
    return new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
      const fail = (error: ArchiveError) => {
        done();
        reject(error);
        void stop();
      };
      const onAbort = () => fail(new ArchiveError("ABORTED"));
      const timer = setTimeout(() => fail(new ArchiveError("TIMEOUT")), idleMs);
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      };
      if (signal?.aborted) return onAbort();
      signal?.addEventListener("abort", onAbort, { once: true });
      reader.read().then(
        (next) => {
          done();
          resolve(next);
        },
        () => fail(new ArchiveError("UNAVAILABLE")),
      );
    });
  }

  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const next = await read();
        if (next.done) {
          if (received !== file.sizeBytes || (md5 && md5.digest("hex") !== file.md5))
            throw new ArchiveError("CHANGED");
          controller.close();
          return;
        }
        received += next.value.byteLength;
        if (received > file.sizeBytes) {
          void stop();
          throw new ArchiveError("CHANGED");
        }
        md5?.update(next.value);
        controller.enqueue(next.value);
      },
      async cancel() {
        await stop();
      },
    },
    { highWaterMark: 0 },
  );
}

export function createGoogleDriveSource(
  options: GoogleHttpOptions & {
    rootFolderId: string;
    maxDepth?: number;
    maxEntries?: number;
    idleTimeoutMs?: number;
  },
): ArchiveFileSource {
  const maxDepth = options.maxDepth ?? 8;
  const maxEntries = options.maxEntries ?? 10_000;

  async function getItem(id: string, signal?: AbortSignal): Promise<DriveItem> {
    const query = new URLSearchParams({ fields: FIELDS, supportsAllDrives: "true" });
    const parsed = itemSchema.safeParse(
      await googleJson(options, `${API}/${id}?${query}`, { signal }),
    );
    if (!parsed.success || parsed.data.id !== id) throw new ArchiveError("INVALID_RESPONSE");
    return parsed.data;
  }

  /** 상위 폴더를 따라 승인 폴더에 닿아야 합니다. 볼 수 없는 상위 폴더는 범위 밖입니다. */
  async function assertInside(item: DriveItem, signal?: AbortSignal): Promise<void> {
    let parent = item.parents?.[0];
    for (let depth = 0; parent && depth < maxDepth; depth++) {
      if (parent === options.rootFolderId) return;
      if (!DRIVE_FILE_ID.test(parent)) break;
      try {
        const folder = await getItem(parent, signal);
        if (folder.trashed || folder.mimeType !== FOLDER) break;
        parent = folder.parents?.[0];
      } catch (error) {
        if (
          error instanceof ArchiveError &&
          (error.code === "NOT_FOUND" || error.code === "PERMISSION_DENIED")
        )
          break;
        throw error;
      }
    }
    throw new ArchiveError("OUTSIDE_FOLDER");
  }

  async function getFile(fileId: string, signal?: AbortSignal): Promise<ArchiveFile> {
    if (!DRIVE_FILE_ID.test(fileId)) throw new ArchiveError("INVALID_FILE_ID");
    const item = await getItem(fileId, signal);
    await assertInside(item, signal);
    return toFile(item);
  }

  return {
    getFile,

    async listFiles(signal): Promise<ArchiveListing> {
      if (!DRIVE_FILE_ID.test(options.rootFolderId)) throw new ArchiveError("INVALID_FILE_ID");
      const listing: ArchiveListing = { files: [], skipped: { shortcut: 0, unsupported: 0 } };
      const queue = [{ id: options.rootFolderId, depth: 0 }];
      const visited = new Set([options.rootFolderId]);
      let entries = 0;
      for (const folder of queue) {
        let pageToken: string | undefined;
        do {
          const query = new URLSearchParams({
            q: `'${folder.id}' in parents and trashed = false`,
            fields: `nextPageToken,files(${FIELDS})`,
            pageSize: "1000",
            supportsAllDrives: "true",
            includeItemsFromAllDrives: "true",
          });
          if (pageToken) query.set("pageToken", pageToken);
          const page = pageSchema.safeParse(
            await googleJson(options, `${API}?${query}`, { signal }),
          );
          if (!page.success) throw new ArchiveError("INVALID_RESPONSE");
          for (const item of page.data.files) {
            if (++entries > maxEntries) throw new ArchiveError("LIMIT_EXCEEDED");
            if (item.mimeType === FOLDER) {
              // 깊이 초과를 조용히 건너뛰면 파일이 누락된 것으로 보이므로 실패시킵니다.
              if (folder.depth + 1 >= maxDepth) throw new ArchiveError("LIMIT_EXCEEDED");
              if (!visited.has(item.id)) queue.push({ id: item.id, depth: folder.depth + 1 });
              visited.add(item.id);
            } else if (item.mimeType === SHORTCUT) listing.skipped.shortcut++;
            else if (
              item.mimeType.startsWith("application/vnd.google-apps.") ||
              item.size === undefined
            )
              listing.skipped.unsupported++;
            else listing.files.push(toFile(item));
          }
          pageToken = page.data.nextPageToken;
        } while (pageToken);
      }
      return listing;
    },

    async openFile(fileId, open: OpenFileOptions = {}) {
      const file = await getFile(fileId, open.signal);
      if (!file.canDownload) throw new ArchiveError("PERMISSION_DENIED");
      if (file.sizeBytes > (open.maxBytes ?? DEFAULT_MAX_DOWNLOAD_BYTES))
        throw new ArchiveError("TOO_LARGE");
      const { md5, headRevisionId } = open.expected ?? {};
      if ((md5 && md5 !== file.md5) || (headRevisionId && headRevisionId !== file.headRevisionId))
        throw new ArchiveError("CHANGED");
      const query = new URLSearchParams({ alt: "media", supportsAllDrives: "true" });
      // 본문 수신에는 전체 timeout 대신 청크 대기 timeout과 호출자 중단 신호를 적용합니다.
      const body = await googleRequest(
        options,
        `${API}/${fileId}?${query}`,
        async (response) => {
          if (!response.body) throw new ArchiveError("INVALID_RESPONSE");
          return response.body;
        },
        { signal: open.signal },
      );
      return {
        file,
        stream: verifiedStream(body, file, options.idleTimeoutMs ?? 30_000, open.signal),
      };
    },
  };
}
