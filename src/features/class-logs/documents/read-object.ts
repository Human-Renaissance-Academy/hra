/**
 * 비공개 저장소의 수업일지 원본을 열고 DB 메타데이터와 일치하는지 확인합니다.
 * 인가·조회 제한은 호출하는 Web·API 서비스가 먼저 수행합니다.
 */
import "server-only";

import { get } from "@vercel/blob";
import { resourceBlobToken } from "@/lib/resource-blob-store";

/**
 * 저장 키가 계약과 다르거나 객체가 없으면 null, 설정 누락·크기 불일치는 오류입니다.
 * 반환한 스트림은 호출자가 끝까지 읽거나 취소해야 합니다.
 */
export async function openClassLogDocumentObject(
  fileId: string,
  file: { storageKey: string; byteSize: number },
  signal?: AbortSignal,
): Promise<{ stream: ReadableStream<Uint8Array>; contentType: string } | null> {
  // UUID 입력의 대소문자 표기와 무관하게 DB 계약의 소문자 저장 키를 대조합니다.
  const key = `class-log-documents/${fileId.toLowerCase()}/original`;
  if (file.storageKey !== key) return null;

  const host = process.env.RESOURCE_PRIVATE_BLOB_HOST;
  const expectedUrl = `https://${host}/${key}`;
  const token = resourceBlobToken(expectedUrl);
  if (!host || !token) throw new Error("비공개 자료 저장소가 연결되지 않았습니다.");
  // 시간 상한은 저장소 응답 헤더까지만 적용합니다. 느린 회선의 본문 전송은 요청 취소만 전파합니다.
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), 45_000);
  let blob: Awaited<ReturnType<typeof get>>;
  try {
    blob = await get(key, {
      access: "private",
      token,
      storeId: host.split(".")[0],
      useCache: false,
      abortSignal: signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal,
    });
  } finally {
    clearTimeout(timer);
  }
  if (!blob || blob.statusCode !== 200) return null;

  if (
    blob.headers?.has("content-range") ||
    blob.blob.pathname !== key ||
    URL.parse(blob.blob.url)?.href !== expectedUrl ||
    blob.blob.size !== file.byteSize
  ) {
    await blob.stream.cancel();
    throw new Error("저장된 원본의 정보가 일치하지 않습니다.");
  }
  return { stream: blob.stream, contentType: blob.blob.contentType };
}
