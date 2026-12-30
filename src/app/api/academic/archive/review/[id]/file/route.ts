/**
 * 과거 과제 원본의 허용된 교수 첨부 다운로드입니다. 내부 항목 ID만 받으며 요청마다 권한을 다시 판정합니다.
 */
import { downloadArchiveFile, portalAccess } from "@/features/academics/archive/download-service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  return downloadArchiveFile(params, request.signal, undefined, portalAccess("FACULTY"));
}
