/**
 * 역할: 수업일지 목록·상세 조회와 웹 상세 주소 생성
 * 사용 위치: src/features/class-logs 화면
 */
import { ApiError, toKoreanMessage } from '../../api/errors';
import type { components } from '../../api/schema';
import { getApiClient } from '../../auth/runtime';
import { classLogStrings } from './strings';

export type ClassLogSummary = components['schemas']['ClassLogSummary'];
export type ClassLogFile = components['schemas']['ClassLogFile'];

export async function fetchClassLogsPage(page: number, cohortId: string | null, signal: AbortSignal) {
  const { data } = await getApiClient().GET('/api/v1/resources/class-logs', {
    params: { query: { page, pageSize: 10, ...(cohortId ? { cohortId } : {}) } },
    signal,
  });
  if (!data) throw new ApiError({ status: 503, code: 'UNAVAILABLE' });
  return data;
}

export async function fetchClassLog(id: string, signal: AbortSignal) {
  const { data } = await getApiClient().GET('/api/v1/resources/class-logs/{id}', {
    params: { path: { id } },
    signal,
  });
  if (!data) throw new ApiError({ status: 503, code: 'UNAVAILABLE' });
  return data;
}

/** 공유에는 로그인이 필요한 웹 상세 주소만 씁니다. 파일 저장 주소는 앱이 알지 못합니다. */
export function classLogWebUrl(baseUrl: string, id: string): string {
  return `${baseUrl}/resources/${encodeURIComponent(id)}`;
}

export function classLogErrorMessage(error: unknown, notFound: string): string {
  if (error instanceof ApiError) {
    if (error.status === 403) return classLogStrings.forbidden;
    if (error.status === 404) return notFound;
  }
  return toKoreanMessage(error);
}
