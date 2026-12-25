/**
 * API v1용 수업일지 문서 조회 Application Service입니다(#637).
 * Web과 같은 공동 자료 열람 정책·조회 제한을 적용하고 비공개 저장 좌표는 서버에 남깁니다.
 * 기능 플래그가 꺼져 있으면 문서 테이블을 조회하지 않고 NOT_FOUND로 끝냅니다.
 */
import "server-only";

import { attachmentDisposition } from "@/lib/resource-download";
import {
  RESOURCE_FILE_SECURITY_HEADERS,
  ResourceFileError,
} from "@/features/resources/file-download/service";
import { enforceResourceReadLimit } from "@/features/resources/read-limit";
import { verifySharedResourceReader } from "@/features/resources/reader";
import type { MePrincipal } from "@/features/users/me/service";
import { openClassLogDocumentObject } from "./read-object";
import {
  findClassLogDocumentDownload,
  findClassLogDocumentHistory,
  findClassLogDocumentListItem,
  findClassLogDocumentPage,
} from "./read-repository";
import { protectedClassLogDocumentStream } from "./read-stream";

/** 현재 계정·역할 → 조회 예산 → 기능 플래그 순서로 확인합니다. */
async function requireReader(principal: MePrincipal): Promise<void> {
  const verified = await verifySharedResourceReader(principal);
  if (verified.kind === "unauthenticated") throw new ResourceFileError("UNAUTHENTICATED");
  if (verified.kind === "forbidden") throw new ResourceFileError("FORBIDDEN");
  await enforceResourceReadLimit(principal.userId);
  if (process.env.CLASS_LOG_DOCUMENTS_ENABLED !== "true") throw new ResourceFileError("NOT_FOUND");
}

export async function listClassLogDocumentsForMember(
  principal: MePrincipal,
  input: { page: number; pageSize: number; cohortId?: string },
) {
  await requireReader(principal);
  return findClassLogDocumentPage({
    limit: input.pageSize,
    offset: (input.page - 1) * input.pageSize,
    cohortId: input.cohortId,
  });
}

export async function getClassLogDocumentForMember(principal: MePrincipal, id: string) {
  await requireReader(principal);
  const [summary, history] = await Promise.all([
    findClassLogDocumentListItem(id),
    findClassLogDocumentHistory(id),
  ]);
  if (!summary || !history) throw new ResourceFileError("NOT_FOUND");
  return { summary, revisions: history.revisions };
}

/** 확정 버전에 속한 원본만 첨부 스트림으로 전달합니다. */
export async function downloadClassLogDocumentForMember(
  principal: MePrincipal,
  fileId: string,
  signal?: AbortSignal,
): Promise<Response> {
  await requireReader(principal);
  const file = await findClassLogDocumentDownload(fileId);
  const object = file && (await openClassLogDocumentObject(fileId, file, signal));
  if (!file || !object) throw new ResourceFileError("NOT_FOUND");
  return new Response(protectedClassLogDocumentStream(object.stream, file.byteSize), {
    headers: {
      ...RESOURCE_FILE_SECURITY_HEADERS,
      "Content-Type": "application/octet-stream",
      "Content-Disposition": attachmentDisposition(file.fileName, false),
      "Content-Length": String(file.byteSize),
    },
  });
}
