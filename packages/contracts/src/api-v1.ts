/**
 * #272 공용 API v1의 공통 오류·페이지네이션·시각(UTC wire vs KST 날짜)·핵심 MVP whitelist DTO 계약입니다.
 *
 * 역할:
 * - Web·Android·iOS 클라이언트가 공유할 기계 판독 가능한 오류 코드와 HTTP 상태 매핑을 고정합니다.
 * - DB row를 직접 반환하지 않고 허용된 공개 필드만 선택하는 whitelist DTO mapper를 제공합니다.
 * - 전송 시각(UTC 밀리초 ISO 문자열)과 한국 시각 기준 달력 날짜(YYYY-MM-DD)를 분리합니다.
 * - Web 앱의 물리 경로 이동(#271) 전에도 서버·클라이언트·계약 테스트가 이 패키지를 정본으로 참조합니다.
 */
import { z } from "zod/v4";
import { getDisplayEmail, USER_ROLES, type UserRole } from "./identity";

/**
 * #272 최소 MVP API의 8개 도메인 경계입니다.
 */
export const API_V1_MVP_DOMAINS = [
  "me",
  "notices",
  "schedule",
  "resources",
  "assignments",
  "submissions",
  "upload",
  "download",
] as const;
export type ApiV1MvpDomain = (typeof API_V1_MVP_DOMAINS)[number];

/**
 * #272 공통 오류 코드 목록입니다.
 * 인증·인가 실패, 입력 검증, 요청 한도 초과, 기능 비활성화, 상태/동시성 충돌, 스토리지 실패를 모두 포함합니다.
 */
export const API_V1_ERROR_CODES = [
  "DISABLED",
  "INVALID_INPUT",
  "UNAUTHENTICATED",
  "FORBIDDEN",
  "NOT_FOUND",
  "CONFLICT",
  "TOO_LARGE",
  "RATE_LIMITED",
  "STORAGE_UNAVAILABLE",
  "UNAVAILABLE",
] as const;
export type ApiV1ErrorCode = (typeof API_V1_ERROR_CODES)[number];

/**
 * 오류 코드별 고정 HTTP 상태 코드 매핑입니다.
 */
export const API_V1_ERROR_STATUS_BY_CODE = {
  INVALID_INPUT: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  TOO_LARGE: 413,
  RATE_LIMITED: 429,
  DISABLED: 503,
  STORAGE_UNAVAILABLE: 503,
  UNAVAILABLE: 503,
} as const satisfies Record<ApiV1ErrorCode, number>;

/**
 * 사용자에게 안전하게 노출할 수 있는 기본 한국어 오류 안내 문구입니다.
 */
export const API_V1_DEFAULT_ERROR_MESSAGES = {
  DISABLED: "현재 사용할 수 없는 기능입니다.",
  INVALID_INPUT: "요청 입력값이 올바르지 않습니다.",
  UNAUTHENTICATED: "로그인이 필요합니다.",
  FORBIDDEN: "요청한 작업에 대한 권한이 없습니다.",
  NOT_FOUND: "요청한 대상을 찾을 수 없습니다.",
  CONFLICT: "다른 변경과 충돌했습니다. 최신 상태를 확인한 뒤 다시 시도해 주세요.",
  TOO_LARGE: "허용된 요청 크기를 초과했습니다.",
  RATE_LIMITED: "요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.",
  STORAGE_UNAVAILABLE: "파일 저장소 처리 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.",
  UNAVAILABLE: "요청을 처리할 수 없습니다. 잠시 후 다시 시도해 주세요.",
} as const satisfies Record<ApiV1ErrorCode, string>;

/**
 * 표준 UUID 식별자 스키마입니다. 줄바꿈·공백 접미사를 허용하지 않습니다.
 */
export const apiV1UuidSchema = z
  .string()
  .length(36)
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

/**
 * 전송 시각(wire timestamp)은 항상 UTC 밀리초 정밀도 ISO-8601(`YYYY-MM-DDTHH:mm:ss.sssZ`)로 고정합니다.
 * KST(+09:00) 표시 변환은 UI 계층에서만 수행합니다.
 */
export const apiV1TimestampSchema = z.iso.datetime({ precision: 3 }).refine((value) => {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === value;
});

/**
 * 한국 시각 기준 수업일·일정일 등 시차로 날짜가 밀리면 안 되는 달력 날짜(`YYYY-MM-DD`) 스키마입니다.
 */
export const apiV1CalendarDateSchema = z.iso.date();

/**
 * Date 객체 또는 정규 UTC ISO 문자열을 API v1 wire timestamp 문자열로 변환합니다.
 */
export function toApiV1Timestamp(value: Date | string): string {
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) {
      throw new TypeError("유효하지 않은 Date 객체입니다.");
    }
    return value.toISOString();
  }
  return apiV1TimestampSchema.parse(value);
}

/**
 * 공통 오류 응답 스키마입니다 (`{ error: { code, message, requestId, retryAfterSeconds? } }`).
 * retryAfterSeconds는 RATE_LIMITED 응답에서만 선택적으로 허용합니다.
 */
export const apiV1ErrorResponseSchema = z
  .object({
    error: z
      .object({
        code: z.enum(API_V1_ERROR_CODES),
        message: z.string().min(1),
        requestId: apiV1UuidSchema,
        retryAfterSeconds: z.number().int().min(1).max(86_400).optional(),
      })
      .strict()
      .refine(
        (error) => error.retryAfterSeconds === undefined || error.code === "RATE_LIMITED",
        "retryAfterSeconds는 RATE_LIMITED 오류에서만 설정할 수 있습니다.",
      ),
  })
  .strict();
export type ApiV1ErrorResponse = z.infer<typeof apiV1ErrorResponseSchema>;

/**
 * 오류 코드에 대응하는 HTTP 상태 코드를 반환합니다.
 */
export function getApiV1ErrorHttpStatus(code: ApiV1ErrorCode): number {
  return API_V1_ERROR_STATUS_BY_CODE[code];
}

/**
 * 내부 예외 속성(stack, sql, cause, token 등)을 제거하고 공개 계약 필드만 선택해 오류 응답을 구성합니다.
 */
export function toApiV1ErrorResponse(input: {
  code: ApiV1ErrorCode;
  message?: string;
  requestId: string;
  retryAfterSeconds?: number;
}): ApiV1ErrorResponse {
  const code = input.code;
  const message =
    typeof input.message === "string" && input.message.trim().length > 0
      ? input.message
      : API_V1_DEFAULT_ERROR_MESSAGES[code];
  const error: ApiV1ErrorResponse["error"] =
    code === "RATE_LIMITED" && input.retryAfterSeconds !== undefined
      ? {
          code,
          message,
          requestId: input.requestId,
          retryAfterSeconds: input.retryAfterSeconds,
        }
      : {
          code,
          message,
          requestId: input.requestId,
        };
  return apiV1ErrorResponseSchema.parse({ error });
}

export const API_V1_DEFAULT_PAGE_SIZE = 10;
export const API_V1_MAX_PAGE_SIZE = 50;

/**
 * 목록 API의 공통 페이지네이션·검색 질의 스키마입니다.
 */
export const apiV1PaginationQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce
      .number()
      .int()
      .min(1)
      .max(API_V1_MAX_PAGE_SIZE)
      .default(API_V1_DEFAULT_PAGE_SIZE),
    q: z
      .string()
      .trim()
      .max(100)
      .optional()
      .transform((value) => (value && value.length > 0 ? value : undefined)),
  })
  .strict();
export type ApiV1PaginationQuery = z.infer<typeof apiV1PaginationQuerySchema>;

/**
 * 목록 API 응답의 공통 페이지네이션 메타데이터 스키마입니다.
 */
export const apiV1PageMetaSchema = z
  .object({
    page: z.number().int().min(1),
    pageSize: z.number().int().min(1).max(API_V1_MAX_PAGE_SIZE),
    totalCount: z.number().int().nonnegative(),
    totalPages: z.number().int().nonnegative(),
    hasNextPage: z.boolean(),
    hasPreviousPage: z.boolean(),
  })
  .strict();
export type ApiV1PageMeta = z.infer<typeof apiV1PageMetaSchema>;

/**
 * page, pageSize, totalCount로부터 일관된 페이지네이션 메타데이터를 계산합니다.
 */
export function toApiV1PageMeta(input: {
  page: number;
  pageSize: number;
  totalCount: number;
}): ApiV1PageMeta {
  const page = Math.trunc(input.page);
  const pageSize = Math.trunc(input.pageSize);
  const totalCount = Math.trunc(input.totalCount);
  const totalPages = totalCount === 0 ? 0 : Math.ceil(totalCount / pageSize);
  return apiV1PageMetaSchema.parse({
    page,
    pageSize,
    totalCount,
    totalPages,
    hasNextPage: totalPages > 0 && page < totalPages,
    hasPreviousPage: totalPages > 0 && page > 1,
  });
}

/**
 * `/api/v1/me` 응답의 사용자 프로필 DTO 스키마입니다.
 * 비밀번호 해시·OAuth provider 식별자·내부 소셜 대체 이메일(@oauth.placeholder)·세션 버전은 제외합니다.
 */
export const apiV1MeResponseSchema = z
  .object({
    user: z
      .object({
        id: apiV1UuidSchema,
        name: z.string().min(1).nullable(),
        email: z.string().min(1).nullable(),
        role: z.enum(USER_ROLES),
        cohortId: apiV1UuidSchema.nullable(),
        imageUrl: z.string().min(1).nullable(),
      })
      .strict(),
  })
  .strict();
export type ApiV1MeResponse = z.infer<typeof apiV1MeResponseSchema>;

/**
 * DB 사용자 행이나 세션 객체에서 `/api/v1/me` 공개 DTO 필드만 안전하게 추출합니다.
 */
export function toApiV1MeResponse(input: {
  id: string;
  name?: string | null;
  email?: string | null;
  role: UserRole;
  cohortId?: string | null;
  image?: string | null;
  imageUrl?: string | null;
}): ApiV1MeResponse {
  const rawImage = input.imageUrl ?? input.image ?? null;
  return apiV1MeResponseSchema.parse({
    user: {
      id: input.id,
      name: typeof input.name === "string" && input.name.trim().length > 0 ? input.name : null,
      email: getDisplayEmail(input.email),
      role: input.role,
      cohortId: input.cohortId ?? null,
      imageUrl: typeof rawImage === "string" && rawImage.trim().length > 0 ? rawImage : null,
    },
  });
}

/**
 * 공개 공지사항 목록 항목의 API v1 whitelist DTO 스키마입니다.
 * 내부 작성자 ID(`authorId`)나 초안 상태 행은 공개 목록 DTO에 포함하지 않습니다.
 */
export const apiV1NoticeSummarySchema = z
  .object({
    id: apiV1UuidSchema,
    title: z.string().min(1),
    excerpt: z.string(),
    pinned: z.boolean(),
    viewCount: z.number().int().nonnegative(),
    createdAt: apiV1TimestampSchema,
    updatedAt: apiV1TimestampSchema,
  })
  .strict();
export type ApiV1NoticeSummary = z.infer<typeof apiV1NoticeSummarySchema>;

/**
 * 공개 공지 목록 GET 응답은 허용된 DTO 배열과 공통 페이지 정보만 전달합니다.
 * 요청한 페이지가 전체 범위를 넘으면 빈 배열과 요청 페이지 번호를 반환합니다.
 */
export const apiV1NoticeListResponseSchema = z
  .object({
    notices: z.array(apiV1NoticeSummarySchema).max(API_V1_MAX_PAGE_SIZE),
    page: apiV1PageMetaSchema,
  })
  .strict();
export type ApiV1NoticeListResponse = z.infer<typeof apiV1NoticeListResponseSchema>;

/**
 * 공지사항 행과 발췌 문자열에서 공개 목록 DTO 필드만 선택합니다.
 */
export function toApiV1NoticeSummary(input: {
  id: string;
  title: string;
  excerpt: string;
  pinned: boolean;
  viewCount: number;
  createdAt: Date | string;
  updatedAt: Date | string;
}): ApiV1NoticeSummary {
  return apiV1NoticeSummarySchema.parse({
    id: input.id,
    title: input.title,
    excerpt: input.excerpt,
    pinned: input.pinned,
    viewCount: input.viewCount,
    createdAt: toApiV1Timestamp(input.createdAt),
    updatedAt: toApiV1Timestamp(input.updatedAt),
  });
}

/**
 * 공개 공지 상세 GET은 본문과 화면에 필요한 최소 필드만 전달합니다.
 * 작성자·발행 상태·고정 여부·이전/다음글은 공개 API 계약에 포함하지 않습니다.
 */
export const apiV1NoticeDetailResponseSchema = z
  .object({
    notice: z
      .object({
        id: apiV1UuidSchema,
        title: z.string().min(1),
        content: z.string(),
        viewCount: z.number().int().nonnegative(),
        createdAt: apiV1TimestampSchema,
      })
      .strict(),
  })
  .strict();
export type ApiV1NoticeDetailResponse = z.infer<typeof apiV1NoticeDetailResponseSchema>;

/** DB 조회 결과에서 공지 상세 API의 허용된 5개 필드만 선택합니다. */
export function toApiV1NoticeDetailResponse(input: {
  id: string;
  title: string;
  content: string;
  viewCount: number;
  createdAt: Date | string;
}): ApiV1NoticeDetailResponse {
  return apiV1NoticeDetailResponseSchema.parse({
    notice: {
      id: input.id,
      title: input.title,
      content: input.content,
      viewCount: input.viewCount,
      createdAt: toApiV1Timestamp(input.createdAt),
    },
  });
}

/**
 * 공개 일정의 시각은 실제 UTC 순간이 아닌 한국 달력의 벽시계 HH:MM 값입니다.
 * 24:00, 초 단위, 시간대 접미어는 허용하지 않습니다.
 */
const apiV1ScheduleWallTimeSchema = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/);

/** 기수와 교수는 화면에 표시할 식별자·이름만 전달합니다. */
const apiV1ScheduleNamedReferenceSchema = z
  .object({ id: apiV1UuidSchema, name: z.string().min(1) })
  .strict();

/** 공개 일정 세션은 강의 내용과 교수 표시 필드만 포함합니다. */
const apiV1ScheduleSessionSchema = z
  .object({
    category: z.enum(["CLASSICS", "ENGLISH", "SPEECH", "SPECIAL_LECTURE", "CASE_STUDY"]),
    content: z.string().nullable(),
    reportCategory: z.string().nullable(),
    subTitle: z.string().nullable(),
    subDescription: z.string().nullable(),
    faculty: apiV1ScheduleNamedReferenceSchema.nullable(),
    order: z.number().int(),
  })
  .strict();

/** 날짜·시각은 한국 달력의 벽시계 값이며 UTC timestamp가 아닙니다. */
const apiV1ScheduleEventSchema = z
  .object({
    id: apiV1UuidSchema,
    calendarDate: apiV1CalendarDateSchema,
    startTime: apiV1ScheduleWallTimeSchema,
    endTime: apiV1ScheduleWallTimeSchema.nullable(),
    eventType: z.enum(["CLASS", "EVENT"]),
    title: z.string().min(1),
    weekNumber: z.number().int().nullable(),
    description: z.string().nullable(),
    cohort: apiV1ScheduleNamedReferenceSchema.nullable(),
    sessions: z.array(apiV1ScheduleSessionSchema),
  })
  .strict();

/** 공개 일정 월 조회는 year·month를 반드시 받고 다른 query key를 거부합니다. */
export const apiV1ScheduleQuerySchema = z
  .object({
    year: z.coerce.number().int().min(1900).max(2100),
    month: z.coerce.number().int().min(1).max(12),
  })
  .strict();
export type ApiV1ScheduleQuery = z.infer<typeof apiV1ScheduleQuerySchema>;

/** 공개 월별 일정 API의 엄격한 응답 계약입니다. */
export const apiV1ScheduleResponseSchema = z
  .object({
    year: z.number().int().min(1900).max(2100),
    month: z.number().int().min(1).max(12),
    timeZone: z.literal("Asia/Seoul"),
    events: z.array(apiV1ScheduleEventSchema),
  })
  .strict();
export type ApiV1ScheduleResponse = z.infer<typeof apiV1ScheduleResponseSchema>;

/**
 * 회원 가이드북 목록은 page와 pageSize만 허용합니다.
 * 기본값은 공통 목록 계약과 같고, 안전한 OFFSET 범위는 Route에서 추가 검증합니다.
 */
export const apiV1GuidebookListQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce
      .number()
      .int()
      .min(1)
      .max(API_V1_MAX_PAGE_SIZE)
      .default(API_V1_DEFAULT_PAGE_SIZE),
  })
  .strict();
export type ApiV1GuidebookListQuery = z.infer<typeof apiV1GuidebookListQuerySchema>;

/**
 * 승인 회원에게 노출하는 가이드북 최소 메타데이터입니다.
 * 작성시각과 비공개 Blob URL·파일명·토큰은 반환하지 않습니다.
 */
export const apiV1GuidebookSummarySchema = z
  .object({
    id: apiV1UuidSchema,
    title: z.string().min(1),
  })
  .strict();
export type ApiV1GuidebookSummary = z.infer<typeof apiV1GuidebookSummarySchema>;

/** DB 조회 결과에서 회원에게 허용된 ID·제목만 선택합니다. */
export function toApiV1GuidebookSummary(input: {
  id: string;
  title: string;
}): ApiV1GuidebookSummary {
  return apiV1GuidebookSummarySchema.parse({ id: input.id, title: input.title });
}

/** 승인 회원 가이드북 GET 응답은 최대 50건과 공통 페이지 정보만 포함합니다. */
export const apiV1GuidebookListResponseSchema = z
  .object({
    guidebooks: z.array(apiV1GuidebookSummarySchema).max(API_V1_MAX_PAGE_SIZE),
    page: apiV1PageMetaSchema,
  })
  .strict();
export type ApiV1GuidebookListResponse = z.infer<typeof apiV1GuidebookListResponseSchema>;

/** 본인 과제 목록은 기존 학생 조회의 페이지 상한과 기본 크기를 그대로 사용합니다. */
export const apiV1AssignmentListQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(API_V1_MAX_PAGE_SIZE).default(20),
  })
  .strict();
export type ApiV1AssignmentListQuery = z.infer<typeof apiV1AssignmentListQuerySchema>;

/** 최종 제출의 식별자와 UTC 시각만 전달하며 작성 계정·업로드 원장은 숨깁니다. */
export const apiV1SubmissionSummarySchema = z
  .object({ submissionId: apiV1UuidSchema, submittedAt: apiV1TimestampSchema })
  .strict();
export type ApiV1SubmissionSummary = z.infer<typeof apiV1SubmissionSummarySchema>;

/** 개인 PDF의 최소 메타데이터입니다. 원본 파일 URL·저장 키·토큰은 포함하지 않습니다. */
export const apiV1SubmissionFileMetadataSchema = z
  .object({
    fileId: apiV1UuidSchema,
    originalName: z.string().min(1).max(255),
    mimeType: z.literal("application/pdf"),
    sizeBytes: z.number().int().min(1).max(52_428_800),
  })
  .strict();
export type ApiV1SubmissionFileMetadata = z.infer<typeof apiV1SubmissionFileMetadataSchema>;

/** 본인에게 공개된 과제의 최소 목록 DTO입니다. 다른 학생·학적 식별자는 제외합니다. */
export const apiV1AssignmentSummarySchema = z
  .object({
    assignmentId: apiV1UuidSchema,
    targetId: apiV1UuidSchema,
    title: z.string().min(1),
    status: z.enum(["PUBLISHED", "CLOSED"]),
    dueAt: apiV1TimestampSchema,
    publishedAt: apiV1TimestampSchema,
    submission: apiV1SubmissionSummarySchema.nullable(),
  })
  .strict();
export type ApiV1AssignmentSummary = z.infer<typeof apiV1AssignmentSummarySchema>;

/** 과제 상세는 지침과 본인 최종 PDF 메타데이터만 추가합니다. */
export const apiV1AssignmentDetailSchema = apiV1AssignmentSummarySchema
  .extend({ instructions: z.string(), file: apiV1SubmissionFileMetadataSchema.nullable() })
  .strict();
export type ApiV1AssignmentDetail = z.infer<typeof apiV1AssignmentDetailSchema>;

/** 총수 조회 없는 학생 서비스의 페이지 결과를 보존하고 추정 totalCount는 만들지 않습니다. */
export const apiV1AssignmentListResponseSchema = z
  .object({
    assignments: z.array(apiV1AssignmentSummarySchema).max(API_V1_MAX_PAGE_SIZE),
    page: z
      .object({
        page: z.number().int().min(1).max(10_000),
        pageSize: z.number().int().min(1).max(API_V1_MAX_PAGE_SIZE),
        hasNextPage: z.boolean(),
      })
      .strict(),
  })
  .strict();
export type ApiV1AssignmentListResponse = z.infer<typeof apiV1AssignmentListResponseSchema>;

/** 과제 상세 GET 응답은 허용된 과제 DTO 하나로 고정합니다. */
export const apiV1AssignmentDetailResponseSchema = z
  .object({ assignment: apiV1AssignmentDetailSchema })
  .strict();
export type ApiV1AssignmentDetailResponse = z.infer<typeof apiV1AssignmentDetailResponseSchema>;

/** 미제출 상태는 두 null로 표현하고 업로드 중 원장·임시 파일은 제공하지 않습니다. */
export const apiV1AssignmentSubmissionResponseSchema = z
  .object({
    submission: apiV1SubmissionSummarySchema.nullable(),
    file: apiV1SubmissionFileMetadataSchema.nullable(),
  })
  .strict();
export type ApiV1AssignmentSubmissionResponse = z.infer<
  typeof apiV1AssignmentSubmissionResponseSchema
>;

/** 제출 최종화는 식별자 세 개만 받고 파일 저장 위치나 사용자 ID를 입력받지 않습니다. */
export const apiV1FinalizeSubmissionInputSchema = z
  .object({
    assignmentId: apiV1UuidSchema,
    uploadIntentId: apiV1UuidSchema,
    submissionKey: apiV1UuidSchema,
  })
  .strict();
export type ApiV1FinalizeSubmissionInput = z.infer<typeof apiV1FinalizeSubmissionInputSchema>;

/** 최초 확정과 같은 키의 성공 복구는 동일한 HTTP 200 결과와 replayed로 구분합니다. */
export const apiV1FinalizedSubmissionResponseSchema = z
  .object({
    submission: z
      .object({
        assignmentId: apiV1UuidSchema,
        submissionId: apiV1UuidSchema,
        submittedAt: apiV1TimestampSchema,
        replayed: z.boolean(),
        file: apiV1SubmissionFileMetadataSchema,
      })
      .strict(),
  })
  .strict();
export type ApiV1FinalizedSubmissionResponse = z.infer<
  typeof apiV1FinalizedSubmissionResponseSchema
>;

/** 비어 있지 않은 안전한 PDF 원본명과 50MiB 이하 크기로 업로드 발급 입력을 제한합니다. */
export const apiV1UploadIntentInputSchema = z
  .object({
    assignmentId: apiV1UuidSchema,
    requestId: apiV1UuidSchema,
    originalName: z
      .string()
      .trim()
      .min(1)
      .max(255)
      .refine((value) => !/[\x00-\x1f\x7f/\\]/.test(value) && /\.pdf$/i.test(value)),
    sizeBytes: z.number().int().min(1).max(52_428_800),
    mimeType: z.literal("application/pdf"),
  })
  .strict();
export type ApiV1UploadIntentInput = z.infer<typeof apiV1UploadIntentInputSchema>;

/** 검증·취소 요청의 업로드 ID는 경로에서 받고 과제 ID만 JSON 본문에서 받습니다. */
export const apiV1UploadSelectionInputSchema = z.object({ assignmentId: apiV1UuidSchema }).strict();
export type ApiV1UploadSelectionInput = z.infer<typeof apiV1UploadSelectionInputSchema>;

/** 서버가 발급한 불투명 경로는 SDK 전송에만 쓰며 해당 발급 ID와 반드시 일치해야 합니다. */
export const apiV1UploadIntentResponseSchema = z
  .object({
    uploadIntentId: apiV1UuidSchema,
    pathname: z
      .string()
      .regex(
        /^academic-uploads\/v1\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/document\.pdf$/,
      ),
    expiresAt: apiV1TimestampSchema,
  })
  .strict()
  .refine(
    (value) =>
      value.pathname === `academic-uploads/v1/${value.uploadIntentId.toLowerCase()}/document.pdf`,
  );
export type ApiV1UploadIntentResponse = z.infer<typeof apiV1UploadIntentResponseSchema>;

/** 객체 검증은 제출 최종화와 구분하며 저장소 상세는 응답에 포함하지 않습니다. */
export const apiV1UploadVerifiedResponseSchema = z
  .object({ state: z.literal("VERIFIED") })
  .strict();
export type ApiV1UploadVerifiedResponse = z.infer<typeof apiV1UploadVerifiedResponseSchema>;

/** 취소는 원장 종료를 나타내며 실제 객체의 즉시 삭제를 의미하지 않습니다. */
export const apiV1UploadCancelledResponseSchema = z
  .object({ state: z.literal("CANCELLED") })
  .strict();
export type ApiV1UploadCancelledResponse = z.infer<typeof apiV1UploadCancelledResponseSchema>;

/*
 * #516 텍스트·발표자료 분리 제출(V2) API v1 계약입니다(추가 전용).
 * - 기존 PDF 단일 제출 operation·DTO는 바꾸지 않고 새 operation과 새 DTO만 추가합니다.
 * - 모든 V2 operation은 ACADEMIC_ENABLED·ACADEMIC_UPLOADS_ENABLED·ACADEMIC_SUBMISSION_ARTIFACTS_ENABLED가
 *   모두 켜져 있을 때만 열리며, 꺼져 있으면 기능 존재를 드러내지 않도록 404(NOT_FOUND)입니다.
 * - 형식·MIME·확장자 상수는 서버 형식 탐지 모듈(`assignment-uploads/formats/types.ts`)과 같아야 합니다.
 *   계약 패키지는 앱 코드를 import하지 않으므로 값을 복제하고, 동치는 단위 테스트가 확인합니다.
 */

/** 과제 제출 형식: 기존 PDF 1개(LEGACY_SINGLE_PDF) 또는 텍스트·발표자료 분리(ARTIFACTS_V2) */
export const API_V1_ASSIGNMENT_SUBMISSION_FORMATS = ["LEGACY_SINGLE_PDF", "ARTIFACTS_V2"] as const;
/** V2 업로드 산출물 유형 */
export const API_V1_ASSIGNMENT_ARTIFACT_TYPES = ["TEXT", "SLIDES"] as const;
/** 제출 파일의 산출물 유형. 기존 PDF 단일 제출 파일은 LEGACY_PDF로 표시합니다. */
export const API_V1_SUBMISSION_FILE_ARTIFACT_TYPES = ["LEGACY_PDF", "TEXT", "SLIDES"] as const;
/** 서버가 구분하는 문서 형식 */
export const API_V1_DOCUMENT_FORMATS = ["PDF", "HWP", "HWPX", "PPT", "PPTX"] as const;
export type ApiV1DocumentFormat = (typeof API_V1_DOCUMENT_FORMATS)[number];
/** 항목별 요구: 필수·선택·미사용 */
export const API_V1_ARTIFACT_REQUIREMENTS = ["REQUIRED", "OPTIONAL", "DISABLED"] as const;

/** 형식별 정규 MIME. 업로드 SDK 전송과 다운로드 메타는 이 값만 사용합니다. */
export const API_V1_DOCUMENT_MIME_TYPES = {
  PDF: "application/pdf",
  HWP: "application/x-hwp",
  HWPX: "application/hwp+zip",
  PPT: "application/vnd.ms-powerpoint",
  PPTX: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
} as const satisfies Record<ApiV1DocumentFormat, string>;

/** 형식별 허용 확장자(소문자, 점 제외) */
export const API_V1_DOCUMENT_EXTENSIONS = {
  PDF: "pdf",
  HWP: "hwp",
  HWPX: "hwpx",
  PPT: "ppt",
  PPTX: "pptx",
} as const satisfies Record<ApiV1DocumentFormat, string>;

/** 산출물 유형별 허용 형식. 텍스트는 PDF·HWP·HWPX, 발표자료는 PDF·PPT·PPTX만 받습니다. */
export const API_V1_ARTIFACT_DOCUMENT_FORMATS = {
  TEXT: ["PDF", "HWP", "HWPX"],
  SLIDES: ["PDF", "PPT", "PPTX"],
} as const satisfies Record<
  (typeof API_V1_ASSIGNMENT_ARTIFACT_TYPES)[number],
  readonly ApiV1DocumentFormat[]
>;

/** 산출물 유형이 형식을 받는지 확인합니다. LEGACY_PDF는 PDF만 받습니다. */
function artifactAcceptsFormat(
  artifactType: (typeof API_V1_SUBMISSION_FILE_ARTIFACT_TYPES)[number],
  fileFormat: ApiV1DocumentFormat,
): boolean {
  if (artifactType === "LEGACY_PDF") return fileFormat === "PDF";
  return (
    API_V1_ARTIFACT_DOCUMENT_FORMATS[artifactType] as readonly ApiV1DocumentFormat[]
  ).includes(fileFormat);
}

/** 보호 다운로드 경로입니다. 저장 키·URL 대신 기존 인가 다운로드 operation의 상대 경로만 제공합니다. */
export function toApiV1SubmissionFileDownloadPath(submissionId: string, fileId: string): string {
  return `/api/v1/submissions/${submissionId.toLowerCase()}/files/${fileId.toLowerCase()}`;
}

const apiV1SubmissionFileDownloadPathPattern =
  /^\/api\/v1\/submissions\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/files\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * 최종 제출 파일 하나의 메타데이터입니다. 저장 키·Blob URL·체크섬·계정 ID는 포함하지 않습니다.
 * downloadPath는 같은 파일의 보호 다운로드 operation(`GET /api/v1/submissions/{id}/files/{fileId}`) 경로입니다.
 */
export const apiV1SubmissionArtifactFileSchema = z
  .object({
    fileId: apiV1UuidSchema,
    artifactType: z.enum(API_V1_SUBMISSION_FILE_ARTIFACT_TYPES),
    fileFormat: z.enum(API_V1_DOCUMENT_FORMATS),
    originalName: z.string().min(1).max(255),
    mimeType: z.string().min(1).max(255),
    sizeBytes: z.number().int().min(1).max(52_428_800),
    downloadPath: z.string().regex(apiV1SubmissionFileDownloadPathPattern),
  })
  .strict()
  .refine(
    (file) =>
      file.mimeType === API_V1_DOCUMENT_MIME_TYPES[file.fileFormat] &&
      artifactAcceptsFormat(file.artifactType, file.fileFormat) &&
      file.downloadPath.endsWith(`/files/${file.fileId.toLowerCase()}`),
  );
export type ApiV1SubmissionArtifactFile = z.infer<typeof apiV1SubmissionArtifactFileSchema>;

/** 파일 목록의 산출물 유형 중복과 합계 상한(100MiB), 다운로드 경로의 제출 ID 일치를 확인합니다. */
function artifactFilesConsistent(
  files: readonly ApiV1SubmissionArtifactFile[],
  submissionId: string | null,
): boolean {
  const types = files.map((file) => file.artifactType);
  return (
    new Set(types).size === types.length &&
    files.reduce((sum, file) => sum + file.sizeBytes, 0) <= 104_857_600 &&
    (submissionId === null ||
      files.every(
        (file) =>
          file.downloadPath === toApiV1SubmissionFileDownloadPath(submissionId, file.fileId),
      ))
  );
}

/**
 * 본인 과제의 제출 형식·항목별 요구·최종 제출 파일 목록 응답입니다(`GET /api/v1/assignments/{id}/artifacts`).
 * - LEGACY_SINGLE_PDF: 두 요구는 null, `file`은 기존 상세와 같은 PDF 메타, `files`는 그 PDF 하나(LEGACY_PDF) 또는 빈 배열입니다.
 * - ARTIFACTS_V2: 두 요구가 지정되고 `file`은 항상 null, `files`는 제출 전 빈 배열·제출 후 항목별 1개(최대 2개)입니다.
 * - 기존 `GET /api/v1/assignments/{id}`에서 `submission != null && file == null`이면 분리 제출일 수 있으므로,
 *   클라이언트는 이 operation의 `files`로 제출물을 확인해야 하며 PDF 미제출·재제출 대상으로 취급하면 안 됩니다.
 */
export const apiV1AssignmentArtifactsResponseSchema = z
  .object({
    assignmentId: apiV1UuidSchema,
    submissionFormat: z.enum(API_V1_ASSIGNMENT_SUBMISSION_FORMATS),
    textRequirement: z.enum(API_V1_ARTIFACT_REQUIREMENTS).nullable(),
    slidesRequirement: z.enum(API_V1_ARTIFACT_REQUIREMENTS).nullable(),
    submission: apiV1SubmissionSummarySchema.nullable(),
    file: apiV1SubmissionFileMetadataSchema.nullable(),
    files: z.array(apiV1SubmissionArtifactFileSchema).max(2),
  })
  .strict()
  .refine((value) => {
    if (!artifactFilesConsistent(value.files, value.submission?.submissionId ?? null)) return false;
    if (value.submission === null && (value.files.length > 0 || value.file !== null)) return false;
    if (value.submissionFormat === "LEGACY_SINGLE_PDF") {
      return (
        value.textRequirement === null &&
        value.slidesRequirement === null &&
        value.files.length === (value.file ? 1 : 0) &&
        value.files.every(
          (file) => file.artifactType === "LEGACY_PDF" && file.fileId === value.file?.fileId,
        )
      );
    }
    return (
      value.textRequirement !== null &&
      value.slidesRequirement !== null &&
      !(value.textRequirement === "DISABLED" && value.slidesRequirement === "DISABLED") &&
      value.file === null &&
      (value.submission === null) === (value.files.length === 0) &&
      value.files.every((file) => file.artifactType !== "LEGACY_PDF")
    );
  });
export type ApiV1AssignmentArtifactsResponse = z.infer<
  typeof apiV1AssignmentArtifactsResponseSchema
>;

/**
 * V2 업로드 의도 발급 입력입니다. 산출물 유형별 허용 형식, 확장자, 형식별 정규 MIME이 모두 선언 형식과 맞아야 합니다.
 * 실제 내용은 업로드 뒤 서버 검증이 다시 판정하므로 이 검사는 사전 차단용입니다.
 */
export const apiV1ArtifactUploadIntentInputSchema = z
  .object({
    assignmentId: apiV1UuidSchema,
    requestId: apiV1UuidSchema,
    artifactType: z.enum(API_V1_ASSIGNMENT_ARTIFACT_TYPES),
    fileFormat: z.enum(API_V1_DOCUMENT_FORMATS),
    originalName: z
      .string()
      .trim()
      .min(1)
      .max(255)
      .refine((value) => !/[\x00-\x1f\x7f/\\]/.test(value)),
    sizeBytes: z.number().int().min(1).max(52_428_800),
    mimeType: z.string().max(255),
  })
  .strict()
  .refine((value) => {
    const dot = value.originalName.lastIndexOf(".");
    return (
      artifactAcceptsFormat(value.artifactType, value.fileFormat) &&
      dot > 0 &&
      value.originalName.slice(dot + 1).toLowerCase() ===
        API_V1_DOCUMENT_EXTENSIONS[value.fileFormat] &&
      value.mimeType === API_V1_DOCUMENT_MIME_TYPES[value.fileFormat]
    );
  });
export type ApiV1ArtifactUploadIntentInput = z.infer<typeof apiV1ArtifactUploadIntentInputSchema>;

/** V2 발급 결과입니다. pathname은 의도 ID 아래 고정 이름 original이며 contentType으로만 SDK 업로드할 수 있습니다. */
export const apiV1ArtifactUploadIntentResponseSchema = z
  .object({
    uploadIntentId: apiV1UuidSchema,
    artifactType: z.enum(API_V1_ASSIGNMENT_ARTIFACT_TYPES),
    fileFormat: z.enum(API_V1_DOCUMENT_FORMATS),
    pathname: z
      .string()
      .regex(
        /^academic-uploads\/v2\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/original$/,
      ),
    contentType: z.string().min(1).max(255),
    expiresAt: apiV1TimestampSchema,
  })
  .strict()
  .refine(
    (value) =>
      value.pathname === `academic-uploads/v2/${value.uploadIntentId.toLowerCase()}/original` &&
      value.contentType === API_V1_DOCUMENT_MIME_TYPES[value.fileFormat] &&
      artifactAcceptsFormat(value.artifactType, value.fileFormat),
  );
export type ApiV1ArtifactUploadIntentResponse = z.infer<
  typeof apiV1ArtifactUploadIntentResponseSchema
>;

/** V2 최종 제출 입력입니다. 검증된 의도 1~2개(항목별 1개)를 같은 submissionKey로 한 번에 확정합니다. */
export const apiV1FinalizeArtifactSubmissionInputSchema = z
  .object({
    assignmentId: apiV1UuidSchema,
    uploadIntentIds: z.array(apiV1UuidSchema).min(1).max(2),
    submissionKey: apiV1UuidSchema,
  })
  .strict();
export type ApiV1FinalizeArtifactSubmissionInput = z.infer<
  typeof apiV1FinalizeArtifactSubmissionInputSchema
>;

/** V2 최초 확정과 같은 키의 성공 복구는 같은 HTTP 200 결과와 replayed로 구분합니다. */
export const apiV1FinalizedArtifactSubmissionResponseSchema = z
  .object({
    submission: z
      .object({
        assignmentId: apiV1UuidSchema,
        submissionId: apiV1UuidSchema,
        submittedAt: apiV1TimestampSchema,
        replayed: z.boolean(),
        files: z.array(apiV1SubmissionArtifactFileSchema).min(1).max(2),
      })
      .strict()
      .refine(
        (value) =>
          value.files.every((file) => file.artifactType !== "LEGACY_PDF") &&
          artifactFilesConsistent(value.files, value.submissionId),
      ),
  })
  .strict();
export type ApiV1FinalizedArtifactSubmissionResponse = z.infer<
  typeof apiV1FinalizedArtifactSubmissionResponseSchema
>;

/**
 * 모바일 로그인 시 선택적으로 보내는 기기 표시 정보입니다.
 * Android·iOS 공용 클라이언트가 사용하며 플랫폼만 필수이고 버전·기기명은 빈 값과 추가 키를 거부합니다.
 */
export const apiV1MobileDeviceSchema = z
  .object({
    platform: z.enum(["ANDROID", "IOS"]),
    appVersion: z.string().min(1).max(32).optional(),
    deviceName: z.string().min(1).max(64).optional(),
  })
  .strict();
export type ApiV1MobileDevice = z.infer<typeof apiV1MobileDeviceSchema>;

/**
 * 이메일·비밀번호 모바일 로그인 요청의 유일한 입력 경계입니다.
 * 이메일은 앞뒤 공백 제거 후 3~320자 이메일 형식, 비밀번호는 변형 없이 1~256자이며 계정·역할 주입을 거부합니다.
 */
export const apiV1MobileLoginInputSchema = z
  .object({
    email: z.string().trim().min(3).max(320).email(),
    password: z.string().min(1).max(256),
    device: apiV1MobileDeviceSchema.optional(),
  })
  .strict();
export type ApiV1MobileLoginInput = z.infer<typeof apiV1MobileLoginInputSchema>;

/**
 * 모바일 세션 갱신 요청은 비어 있지 않은 불투명 refresh token 하나만 받습니다.
 * 클라이언트는 토큰 내부 구조를 해석하지 않으며 HTTP 계층의 본문 크기 제한은 별도로 적용합니다.
 */
export const apiV1MobileRefreshInputSchema = z.object({ refreshToken: z.string().min(1) }).strict();
export type ApiV1MobileRefreshInput = z.infer<typeof apiV1MobileRefreshInputSchema>;

/**
 * 모바일 단일 세션 로그아웃은 갱신과 동일한 토큰 입력 제약을 사용합니다.
 * 서버는 알 수 없거나 이미 폐기된 토큰도 204로 처리하며 사용자 ID 등 추가 키는 허용하지 않습니다.
 */
export const apiV1MobileLogoutInputSchema = apiV1MobileRefreshInputSchema.clone();
export type ApiV1MobileLogoutInput = z.infer<typeof apiV1MobileLogoutInputSchema>;

/**
 * 로그인·갱신 성공 시 모바일 클라이언트가 교체 저장하는 엄격한 세션 DTO입니다.
 * 두 토큰은 불투명한 비어 있지 않은 문자열이고 만료 시각은 기존 UTC 밀리초 계약을 재사용합니다.
 */
export const apiV1MobileSessionSchema = z
  .object({
    tokenType: z.literal("Bearer"),
    accessToken: z.string().min(1),
    accessTokenExpiresAt: apiV1TimestampSchema,
    refreshToken: z.string().min(1),
    refreshTokenExpiresAt: apiV1TimestampSchema,
  })
  .strict();
export type ApiV1MobileSession = z.infer<typeof apiV1MobileSessionSchema>;

/**
 * 모바일 로그인 성공 응답은 세션과 기존 본인 프로필의 공개 사용자 DTO만 제공합니다.
 * PENDING도 표현하지만 비밀번호 해시·세션 버전 등 내부 인증 필드는 기존 사용자 스키마로 차단합니다.
 */
export const apiV1MobileLoginResponseSchema = z
  .object({
    session: apiV1MobileSessionSchema,
    user: apiV1MeResponseSchema.shape.user,
  })
  .strict();
export type ApiV1MobileLoginResponse = z.infer<typeof apiV1MobileLoginResponseSchema>;

/**
 * 모바일 갱신 성공 응답은 회전된 세션만 반환합니다.
 * 프로필이나 이전 토큰을 덧붙이지 않아 클라이언트가 두 토큰을 함께 교체하도록 경계를 고정합니다.
 */
export const apiV1MobileRefreshResponseSchema = z
  .object({ session: apiV1MobileSessionSchema })
  .strict();
export type ApiV1MobileRefreshResponse = z.infer<typeof apiV1MobileRefreshResponseSchema>;

/**
 * 모바일 인증의 429 응답은 기존 RATE_LIMITED 코드와 1~900초 재시도 값을 사용합니다.
 * 로그인 IP·이메일·조합 제한의 15분 창을 표현하며 60초 상한인 학사 오류와 분리합니다.
 */
export const apiV1MobileRateLimitedErrorSchema = z
  .object({
    error: z
      .object({
        code: z.literal("RATE_LIMITED"),
        message: z.string().min(1),
        requestId: apiV1UuidSchema,
        retryAfterSeconds: z.number().int().min(1).max(900),
      })
      .strict(),
  })
  .strict();
export type ApiV1MobileRateLimitedError = z.infer<typeof apiV1MobileRateLimitedErrorSchema>;

/**
 * 자료실 파일·메타데이터 조회의 사용자별 빈도 제한(#444) 429 응답입니다.
 * 가장 긴 제한 창(1시간)에 맞춰 1~3600초 재시도 값을 항상 포함하며 `Retry-After` 헤더와 같은 값입니다.
 */
export const apiV1ResourceRateLimitedErrorSchema = z
  .object({
    error: z
      .object({
        code: z.literal("RATE_LIMITED"),
        message: z.string().min(1),
        requestId: apiV1UuidSchema,
        retryAfterSeconds: z.number().int().min(1).max(3600),
      })
      .strict(),
  })
  .strict();
export type ApiV1ResourceRateLimitedError = z.infer<typeof apiV1ResourceRateLimitedErrorSchema>;

/**
 * 승인 회원 자료 목록(강의자료·주차별 텍스트)은 page와 pageSize만 허용합니다.
 * 가이드북 목록과 같은 기본값·상한이며 안전한 OFFSET 범위는 Route와 서비스에서 추가 검증합니다.
 */
export const apiV1ResourceListQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce
      .number()
      .int()
      .min(1)
      .max(API_V1_MAX_PAGE_SIZE)
      .default(API_V1_DEFAULT_PAGE_SIZE),
  })
  .strict();
export type ApiV1ResourceListQuery = z.infer<typeof apiV1ResourceListQuerySchema>;

/** 강의자료 대상은 학생용·교수용 두 값뿐이며 MEMBER에게는 학생용만 조회됩니다. */
export const API_V1_CLASS_MATERIAL_AUDIENCES = ["STUDENT", "FACULTY"] as const;

/**
 * 강의자료 목록 항목입니다. 수업일은 한국 달력 날짜이며 시간대 없는 작성 시각은 보내지 않습니다.
 * 원본 파일 URL·파일명·업로더 계정과 이름·Blob 토큰은 포함하지 않습니다.
 */
export const apiV1ClassMaterialSummarySchema = z
  .object({
    id: apiV1UuidSchema,
    title: z.string().min(1),
    audience: z.enum(API_V1_CLASS_MATERIAL_AUDIENCES),
    weekNumber: z.number().int().nullable(),
    lectureTitle: z.string().nullable(),
    classDate: apiV1CalendarDateSchema.nullable(),
  })
  .strict();
export type ApiV1ClassMaterialSummary = z.infer<typeof apiV1ClassMaterialSummarySchema>;

/** 강의자료 상세는 목록 필드에 다운로드 표시용 원본 파일명만 추가합니다. */
export const apiV1ClassMaterialDetailSchema = apiV1ClassMaterialSummarySchema
  .extend({ fileName: z.string().min(1) })
  .strict();
export type ApiV1ClassMaterialDetail = z.infer<typeof apiV1ClassMaterialDetailSchema>;

type ClassMaterialSummaryInput = {
  id: string;
  title: string;
  audience: string;
  weekNumber: number | null;
  lectureTitle: string | null;
  classDate: string | null;
};

/** 저장소 결과에서 강의자료 목록 DTO의 허용 필드만 선택합니다. */
export function toApiV1ClassMaterialSummary(
  input: ClassMaterialSummaryInput,
): ApiV1ClassMaterialSummary {
  return apiV1ClassMaterialSummarySchema.parse({
    id: input.id,
    title: input.title,
    audience: input.audience,
    weekNumber: input.weekNumber,
    lectureTitle: input.lectureTitle,
    classDate: input.classDate,
  });
}

/** 강의자료 목록 GET 응답은 최대 50건과 공통 페이지 정보만 포함합니다. */
export const apiV1ClassMaterialListResponseSchema = z
  .object({
    classMaterials: z.array(apiV1ClassMaterialSummarySchema).max(API_V1_MAX_PAGE_SIZE),
    page: apiV1PageMetaSchema,
  })
  .strict();
export type ApiV1ClassMaterialListResponse = z.infer<typeof apiV1ClassMaterialListResponseSchema>;

/** 강의자료 상세 GET 응답은 허용된 DTO 하나로 고정합니다. */
export const apiV1ClassMaterialDetailResponseSchema = z
  .object({ classMaterial: apiV1ClassMaterialDetailSchema })
  .strict();
export type ApiV1ClassMaterialDetailResponse = z.infer<
  typeof apiV1ClassMaterialDetailResponseSchema
>;

/** 저장소 결과에서 강의자료 상세 DTO의 허용 필드만 선택합니다. */
export function toApiV1ClassMaterialDetailResponse(
  input: ClassMaterialSummaryInput & { fileName: string },
): ApiV1ClassMaterialDetailResponse {
  return apiV1ClassMaterialDetailResponseSchema.parse({
    classMaterial: { ...toApiV1ClassMaterialSummary(input), fileName: input.fileName },
  });
}

/** 주차별 텍스트의 기수는 표시용 ID·이름만 전달합니다. */
const apiV1WeeklyTextCohortSchema = z
  .object({ id: apiV1UuidSchema, name: z.string().min(1) })
  .strict();

/**
 * 주차별 텍스트 목록 항목입니다. 본문·첨부 존재 여부만 알리고 본문·원본 파일 URL·파일명은 제외합니다.
 * 수업일은 한국 달력 날짜이며 시간대 없는 작성 시각은 보내지 않습니다.
 */
export const apiV1WeeklyTextSummarySchema = z
  .object({
    id: apiV1UuidSchema,
    title: z.string().min(1),
    textType: z.string().min(1).nullable(),
    cohort: apiV1WeeklyTextCohortSchema.nullable(),
    classDate: apiV1CalendarDateSchema.nullable(),
    hasBody: z.boolean(),
    hasFile: z.boolean(),
  })
  .strict();
export type ApiV1WeeklyTextSummary = z.infer<typeof apiV1WeeklyTextSummarySchema>;

/** 주차별 텍스트 상세는 Markdown 본문과 첨부 표시용 파일명만 추가합니다. 첨부 사진은 제공하지 않습니다. */
export const apiV1WeeklyTextDetailSchema = apiV1WeeklyTextSummarySchema
  .extend({ body: z.string().min(1).nullable(), fileName: z.string().min(1).nullable() })
  .strict();
export type ApiV1WeeklyTextDetail = z.infer<typeof apiV1WeeklyTextDetailSchema>;

type WeeklyTextSummaryInput = {
  id: string;
  title: string;
  textType: string | null;
  cohort: { id: string; name: string } | null;
  classDate: string | null;
  hasBody: boolean;
  hasFile: boolean;
};

/** 저장소 결과에서 주차별 텍스트 목록 DTO의 허용 필드만 선택합니다. 빈 분류는 null로 정규화합니다. */
export function toApiV1WeeklyTextSummary(input: WeeklyTextSummaryInput): ApiV1WeeklyTextSummary {
  return apiV1WeeklyTextSummarySchema.parse({
    id: input.id,
    title: input.title,
    textType:
      typeof input.textType === "string" && input.textType.trim().length > 0
        ? input.textType
        : null,
    cohort: input.cohort ? { id: input.cohort.id, name: input.cohort.name } : null,
    classDate: input.classDate,
    hasBody: input.hasBody,
    hasFile: input.hasFile,
  });
}

/** 주차별 텍스트 목록 GET 응답은 최대 50건과 공통 페이지 정보만 포함합니다. */
export const apiV1WeeklyTextListResponseSchema = z
  .object({
    weeklyTexts: z.array(apiV1WeeklyTextSummarySchema).max(API_V1_MAX_PAGE_SIZE),
    page: apiV1PageMetaSchema,
  })
  .strict();
export type ApiV1WeeklyTextListResponse = z.infer<typeof apiV1WeeklyTextListResponseSchema>;

/** 주차별 텍스트 상세 GET 응답은 허용된 DTO 하나로 고정합니다. */
export const apiV1WeeklyTextDetailResponseSchema = z
  .object({ weeklyText: apiV1WeeklyTextDetailSchema })
  .strict();
export type ApiV1WeeklyTextDetailResponse = z.infer<typeof apiV1WeeklyTextDetailResponseSchema>;

/** 저장소 결과에서 주차별 텍스트 상세 DTO의 허용 필드만 선택합니다. 빈 본문·파일명은 null로 정규화합니다. */
export function toApiV1WeeklyTextDetailResponse(
  input: WeeklyTextSummaryInput & { body: string | null; fileName: string | null },
): ApiV1WeeklyTextDetailResponse {
  return apiV1WeeklyTextDetailResponseSchema.parse({
    weeklyText: {
      ...toApiV1WeeklyTextSummary(input),
      body: typeof input.body === "string" && input.body.length > 0 ? input.body : null,
      fileName:
        typeof input.fileName === "string" && input.fileName.length > 0 ? input.fileName : null,
    },
  });
}

/** 수업일지 문서 목록(#637)은 page·pageSize와 선택 기수만 허용합니다. */
export const apiV1ClassLogListQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    pageSize: z.coerce
      .number()
      .int()
      .min(1)
      .max(API_V1_MAX_PAGE_SIZE)
      .default(API_V1_DEFAULT_PAGE_SIZE),
    cohortId: apiV1UuidSchema.optional(),
  })
  .strict();
export type ApiV1ClassLogListQuery = z.infer<typeof apiV1ClassLogListQuerySchema>;

/** 수업일지 한 건의 목록 정보입니다. 작성자와 저장 좌표는 반환하지 않습니다. */
export const apiV1ClassLogSummarySchema = z
  .object({
    id: apiV1UuidSchema,
    title: z.string(),
    cohortId: apiV1UuidSchema,
    cohortName: z.string(),
    classDay: apiV1CalendarDateSchema,
    weekNumber: z.number().int().min(1),
    hasPdf: z.boolean(),
    hangulFormat: z.enum(["HWP", "HWPX"]).nullable(),
  })
  .strict();
export type ApiV1ClassLogSummary = z.infer<typeof apiV1ClassLogSummarySchema>;

export const apiV1ClassLogListResponseSchema = z
  .object({
    classLogs: z.array(apiV1ClassLogSummarySchema).max(API_V1_MAX_PAGE_SIZE),
    cohorts: z.array(z.object({ id: apiV1UuidSchema, name: z.string() }).strict()),
    page: apiV1PageMetaSchema,
  })
  .strict();
export type ApiV1ClassLogListResponse = z.infer<typeof apiV1ClassLogListResponseSchema>;

/** 확정본의 원본 파일 하나입니다. 다운로드는 id를 보호 파일 경로에 넣어 요청합니다. */
export const apiV1ClassLogFileSchema = z
  .object({
    id: apiV1UuidSchema,
    format: z.enum(["PDF", "HWP", "HWPX"]),
    byteSize: z.number().int().min(1),
    fileName: z.string().min(1),
    uploadedAt: apiV1TimestampSchema,
  })
  .strict();
export type ApiV1ClassLogFile = z.infer<typeof apiV1ClassLogFileSchema>;

export const apiV1ClassLogDetailResponseSchema = z
  .object({
    classLog: apiV1ClassLogSummarySchema,
    revisions: z.array(
      z
        .object({
          version: z.number().int().min(1),
          changeNote: z.string().nullable(),
          createdAt: apiV1TimestampSchema,
          pdf: apiV1ClassLogFileSchema.nullable(),
          hangul: apiV1ClassLogFileSchema.nullable(),
        })
        .strict(),
    ),
  })
  .strict();
export type ApiV1ClassLogDetailResponse = z.infer<typeof apiV1ClassLogDetailResponseSchema>;
