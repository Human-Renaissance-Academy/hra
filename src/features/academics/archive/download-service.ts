/**
 * 아카이브 원본의 보호 다운로드입니다. 사용처: `/api/academic/archive/[id]/file`(승인자),
 * `/api/academic/archive/{mine,review}/[id]/file`(학생·교수).
 * 플래그 → 인증 → 내부 ID → 대상별 객체 인가·감사(`ArchiveDownloadAccess`) → 공급자 재확인 → 스트리밍 순서를 지킵니다.
 * Drive 파일 ID·URL·토큰·공급자 오류 원문은 응답에 담지 않으며 원본을 메모리에 모으지 않습니다.
 */
import "server-only";
import { z } from "zod/v4";
import { getRequestSession } from "@/lib/request-session";
import { attachmentDisposition } from "@/lib/resource-download";
import { logServerError } from "@/lib/errors";
import {
  ArchiveServiceError,
  authorizeArchiveDownload,
  isArchiveEnabled,
  recordArchiveDownloadFailure,
  type ArchiveDownloadGrant,
  type ArchiveSource,
} from "./application-service";
import { isArchivePortalEnabled, type ArchiveAudience } from "./authorization";
import { ArchiveError, type ArchiveErrorCode } from "./contracts";
import { DEFAULT_MAX_DOWNLOAD_BYTES } from "./google-drive-provider";
import { authorizePortalDownload, recordPortalDownloadFailure } from "./portal-service";
import { getConfiguredArchiveSource } from "./provider-config";

/** 대상별 인가·감사. 스트리밍과 오류 응답은 모두 같은 경로를 씁니다. */
export interface ArchiveDownloadAccess {
  enabled(): boolean;
  authorize(itemId: string): Promise<ArchiveDownloadGrant>;
  fail(grant: ArchiveDownloadGrant): Promise<void>;
}

const approverAccess: ArchiveDownloadAccess = {
  enabled: isArchiveEnabled,
  authorize: authorizeArchiveDownload,
  fail: recordArchiveDownloadFailure,
};

export function portalAccess(audience: ArchiveAudience): ArchiveDownloadAccess {
  return {
    enabled: () => isArchivePortalEnabled(audience),
    authorize: (itemId) => authorizePortalDownload(audience, itemId),
    fail: (grant) => recordPortalDownloadFailure(audience, grant),
  };
}

const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

const failures = {
  UNAUTHENTICATED: [401, "로그인이 필요합니다."],
  FORBIDDEN: [403, "아카이브 파일에 접근할 수 없습니다."],
  NOT_FOUND: [404, "파일을 찾을 수 없습니다."],
  CHANGED: [409, "원본이 변경되었습니다. 동기화 미리보기로 확인해 주세요."],
  NOT_DOWNLOADABLE: [409, "원본 파일을 제공할 수 없는 항목입니다."],
  TOO_LARGE: [413, "파일이 내려받기 크기 제한을 넘었습니다."],
  RATE_LIMITED: [429, "요청이 많습니다. 잠시 후 다시 시도해 주세요."],
  UNAVAILABLE: [503, "파일을 제공할 수 없습니다. 잠시 후 다시 시도해 주세요."],
} as const;
type Failure = keyof typeof failures;

/** 공급자 오류는 고정 코드로만 바꿉니다. */
const PROVIDER_FAILURES: Partial<Record<ArchiveErrorCode, Failure>> = {
  CHANGED: "CHANGED",
  TOO_LARGE: "TOO_LARGE",
  RATE_LIMITED: "RATE_LIMITED",
  NOT_FOUND: "NOT_DOWNLOADABLE",
  PERMISSION_DENIED: "NOT_DOWNLOADABLE",
  OUTSIDE_FOLDER: "NOT_DOWNLOADABLE",
  SHORTCUT_REJECTED: "NOT_DOWNLOADABLE",
  UNSUPPORTED_TYPE: "NOT_DOWNLOADABLE",
};

function respond(failure: Failure): Response {
  const [status, message] = failures[failure];
  return new Response(message, {
    status,
    headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" },
  });
}

/** 실패 감사 자체가 실패해도 원래 결과를 바꾸지 않습니다. */
async function auditFailure(access: ArchiveDownloadAccess, grant: ArchiveDownloadGrant) {
  try {
    await access.fail(grant);
  } catch (error) {
    logServerError("academic-archive/download-audit", error);
  }
}

/** 전송 도중의 공급자 오류를 고정 오류로 바꾸고 감사에 남깁니다. */
function protectedStream(
  source: ReadableStream<Uint8Array>,
  onFailure: () => Promise<void>,
): ReadableStream<Uint8Array> {
  const reader = source.getReader();
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          const next = await reader.read();
          if (next.done) controller.close();
          else controller.enqueue(next.value);
        } catch {
          await onFailure();
          controller.error(new Error("파일 전송이 중단되었습니다."));
        }
      },
      async cancel() {
        await reader.cancel().catch(() => undefined);
      },
    },
    { highWaterMark: 0 },
  );
}

export async function downloadArchiveFile(
  params: Promise<{ id: string }>,
  signal?: AbortSignal,
  source?: ArchiveSource,
  access: ArchiveDownloadAccess = approverAccess,
): Promise<Response> {
  // 꺼진 기능은 주체와 관계없이 존재를 드러내지 않습니다.
  if (!access.enabled()) return respond("NOT_FOUND");
  let grant: ArchiveDownloadGrant | undefined;
  try {
    if (!(await getRequestSession())?.user?.id) return respond("UNAUTHENTICATED");
    // 계정 확인이 식별자 검증보다 먼저라 승인자 경로의 비승인자에게는 항상 403입니다.
    const { id } = await params;
    grant = await access.authorize(z.string().parse(id));
    if (grant.sizeBytes !== null && grant.sizeBytes > DEFAULT_MAX_DOWNLOAD_BYTES) {
      await auditFailure(access, grant);
      return respond("TOO_LARGE");
    }
    const { provider } = source ?? getConfiguredArchiveSource();
    const { file, stream } = await provider.openFile(grant.driveFileId, {
      expected: grant.expected,
      maxBytes: DEFAULT_MAX_DOWNLOAD_BYTES,
      signal,
    });
    const granted = grant;
    return new Response(
      protectedStream(stream, () => auditFailure(access, granted)),
      {
        headers: {
          ...headers,
          "Content-Type": "application/octet-stream",
          "Content-Disposition": attachmentDisposition(grant.fileName || "아카이브 파일"),
          "Content-Length": String(file.sizeBytes),
          "Content-Security-Policy": "sandbox; default-src 'none'",
          "X-Request-Id": grant.correlationId,
        },
      },
    );
  } catch (error) {
    if (grant) await auditFailure(access, grant);
    if (error instanceof ArchiveError) {
      return respond(PROVIDER_FAILURES[error.code] ?? "UNAVAILABLE");
    }
    if (error instanceof ArchiveServiceError) {
      if (error.code === "FORBIDDEN") return respond("FORBIDDEN");
      if (error.code === "NOT_FOUND" || error.code === "INVALID_INPUT") return respond("NOT_FOUND");
      if (error.code === "NOT_DOWNLOADABLE") return respond("NOT_DOWNLOADABLE");
    }
    logServerError("academic-archive/download", error);
    return respond("UNAVAILABLE");
  }
}
