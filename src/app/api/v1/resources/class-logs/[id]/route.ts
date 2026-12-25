/** 수업일지 문서 상세(수정본 이력) API v1 어댑터입니다(#637). */
import { apiV1ClassLogDetailResponseSchema } from "@hra/contracts/api-v1";
import {
  resolveResourcePrincipal,
  withResourcePrincipal,
} from "@/app/api/v1/resources/_lib/principal";
import { getClassLogDocumentForMember } from "@/features/class-logs/documents/member-service";
import {
  parseResourceId,
  resourceErrorResponse,
  resourceJsonResponse,
  resourceRateLimitedResponse,
} from "@/features/resources/api-v1/http";
import { ResourceFileError } from "@/features/resources/file-download/service";
import { ResourceReadRateLimitError } from "@/features/resources/read-limit";
import { logServerError } from "@/lib/errors";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Params = { params: Promise<{ id: string }> };

async function handleGet(request: Request, params: Params["params"]): Promise<Response> {
  const requestId = crypto.randomUUID();
  try {
    const id = await parseResourceId(request, params);
    if (!id) return resourceErrorResponse("INVALID_INPUT", requestId);
    const principal = await resolveResourcePrincipal();
    if (!principal) return resourceErrorResponse("UNAUTHENTICATED", requestId);
    const { summary, revisions } = await getClassLogDocumentForMember(principal, id);
    return resourceJsonResponse(
      apiV1ClassLogDetailResponseSchema.parse({ classLog: summary, revisions }),
      requestId,
    );
  } catch (error) {
    if (error instanceof ResourceFileError) return resourceErrorResponse(error.code, requestId);
    if (error instanceof ResourceReadRateLimitError)
      return resourceRateLimitedResponse(error, requestId);
    logServerError("api-v1/resources/class-logs/detail", error, { requestId });
    return resourceErrorResponse("UNAVAILABLE", requestId);
  }
}

export async function GET(request: Request, { params }: Params): Promise<Response> {
  return withResourcePrincipal(request, false, () => handleGet(request, params));
}
