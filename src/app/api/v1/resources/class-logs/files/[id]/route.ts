/**
 * 수업일지 원본(PDF·HWP·HWPX) 첨부 다운로드 API v1 어댑터입니다(#637).
 * 응답은 서버가 읽은 첨부 스트림이며 저장소 URL로 리다이렉트하지 않습니다.
 */
import {
  resolveResourcePrincipal,
  withResourcePrincipal,
} from "@/app/api/v1/resources/_lib/principal";
import { downloadClassLogDocumentForMember } from "@/features/class-logs/documents/member-service";
import { handleResourceFileRequest } from "@/features/resources/api-v1/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  return withResourcePrincipal(request, true, () =>
    handleResourceFileRequest(
      request,
      params,
      "api-v1/resources/class-logs/file",
      resolveResourcePrincipal,
      downloadClassLogDocumentForMember,
    ),
  );
}
