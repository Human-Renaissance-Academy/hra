/**
 * 과거 과제 아카이브 원본의 같은 출처 첨부 다운로드입니다.
 * 내부 항목 ID 외의 입력(Drive ID·URL)은 받지 않습니다.
 */
import { downloadArchiveFile } from "@/features/academics/archive/download-service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  return downloadArchiveFile(params, request.signal);
}
