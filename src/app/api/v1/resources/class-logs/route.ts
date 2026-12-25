/**
 * 수업일지 문서 목록 API v1 어댑터입니다(#637).
 * 입력·주체만 확인하고 인가·조회는 Application Service에 맡깁니다.
 */
import {
  apiV1ClassLogListQuerySchema,
  apiV1ClassLogListResponseSchema,
  toApiV1PageMeta,
} from "@hra/contracts/api-v1";
import {
  resolveResourcePrincipal,
  withResourcePrincipal,
} from "@/app/api/v1/resources/_lib/principal";
import { listClassLogDocumentsForMember } from "@/features/class-logs/documents/member-service";
import {
  resourceErrorResponse,
  resourceJsonResponse,
  resourceRateLimitedResponse,
} from "@/features/resources/api-v1/http";
import { ResourceFileError } from "@/features/resources/file-download/service";
import { ResourceReadRateLimitError } from "@/features/resources/read-limit";
import { logServerError } from "@/lib/errors";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const allowedKeys = new Set(["page", "pageSize", "cohortId"]);

function parseQuery(request: Request) {
  const values: Record<string, string> = {};
  for (const [key, value] of new URL(request.url).searchParams) {
    if (!allowedKeys.has(key) || Object.hasOwn(values, key)) return null;
    values[key] = value;
  }
  const parsed = apiV1ClassLogListQuerySchema.safeParse(values);
  return parsed.success ? parsed.data : null;
}

async function handleGet(request: Request): Promise<Response> {
  const requestId = crypto.randomUUID();
  try {
    const input = parseQuery(request);
    if (!input) return resourceErrorResponse("INVALID_INPUT", requestId);
    const principal = await resolveResourcePrincipal();
    if (!principal) return resourceErrorResponse("UNAUTHENTICATED", requestId);
    const result = await listClassLogDocumentsForMember(principal, input);
    return resourceJsonResponse(
      apiV1ClassLogListResponseSchema.parse({
        classLogs: result.items,
        cohorts: result.cohorts,
        page: toApiV1PageMeta({
          page: input.page,
          pageSize: input.pageSize,
          totalCount: result.totalCount,
        }),
      }),
      requestId,
    );
  } catch (error) {
    if (error instanceof ResourceFileError) return resourceErrorResponse(error.code, requestId);
    if (error instanceof ResourceReadRateLimitError)
      return resourceRateLimitedResponse(error, requestId);
    logServerError("api-v1/resources/class-logs", error, { requestId });
    return resourceErrorResponse("UNAVAILABLE", requestId);
  }
}

export async function GET(request: Request): Promise<Response> {
  return withResourcePrincipal(request, false, () => handleGet(request));
}
