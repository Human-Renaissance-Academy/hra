// @vitest-environment node
/**
 * 수업일지 문서 API v1(#637)의 인증·인가·기능 비활성·입력·파일 응답 경계를 확인합니다.
 * DB와 저장소는 mock이며 실제 비공개 저장소에 접속하지 않습니다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ResourceReadRateLimitError } from "@/features/resources/read-limit";

const state = vi.hoisted(() => ({
  session: null as null | { user: { id: string; role: string } },
  reserve: vi.fn(),
  page: vi.fn(),
  item: vi.fn(),
  history: vi.fn(),
  download: vi.fn(),
  object: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ auth: async () => state.session }));
vi.mock("@/lib/api-v1-principal", () => ({
  freshMobilePrincipalIdentity: async () => undefined,
  withApiV1Principal: (_: Request, handler: () => Promise<Response>) => handler(),
}));
// 실제 reader를 거쳐 요청 한 번이 조회 예산을 정확히 한 번 쓰는지 확인합니다.
vi.mock("@/features/users/me/service", () => ({
  getCurrentProfile: async (principal: { userId: string; role: string }) => ({
    id: principal.userId,
    role: principal.role,
    cohortId: null,
  }),
}));
vi.mock("@/features/resources/read-limit", async (original) => ({
  ...(await original<typeof import("@/features/resources/read-limit")>()),
  enforceResourceReadLimit: state.reserve,
}));
vi.mock("@/features/class-logs/documents/read-repository", () => ({
  findClassLogDocumentPage: state.page,
  findClassLogDocumentListItem: state.item,
  findClassLogDocumentHistory: state.history,
  findClassLogDocumentDownload: state.download,
}));
vi.mock("@/features/class-logs/documents/read-object", () => ({
  openClassLogDocumentObject: state.object,
}));

import { GET as listGet } from "@/app/api/v1/resources/class-logs/route";
import { GET as detailGet } from "@/app/api/v1/resources/class-logs/[id]/route";
import { GET as fileGet } from "@/app/api/v1/resources/class-logs/files/[id]/route";

const id = "11111111-1111-4111-8111-111111111111";
const summary = {
  id,
  title: "11주차 수업일지",
  cohortId: id,
  cohortName: "20기",
  classDay: "2026-11-21",
  weekNumber: 11,
  hasPdf: true,
  hangulFormat: "HWPX",
};
const base = "http://localhost/api/v1/resources/class-logs";
const params = { params: Promise.resolve({ id }) };
const requests = [
  () => listGet(new Request(base)),
  () => detailGet(new Request(`${base}/${id}`), params),
  () => fileGet(new Request(`${base}/files/${id}`), params),
];
const calls = () => requests.map((request) => request());

beforeEach(() => {
  vi.stubEnv("CLASS_LOG_DOCUMENTS_ENABLED", "true");
  state.session = { user: { id, role: "MEMBER" } };
  state.page.mockResolvedValue({
    items: [summary],
    totalCount: 1,
    cohorts: [{ id, name: "20기" }],
  });
  state.item.mockResolvedValue(summary);
  state.history.mockResolvedValue({ weekNumber: 11, classDay: "2026-11-21", revisions: [] });
  state.download.mockResolvedValue({ fileName: "일지.hwpx", byteSize: 3, format: "HWPX" });
  state.object.mockImplementation(async () => ({
    stream: new Response("abc").body,
    contentType: "application/octet-stream",
  }));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("수업일지 문서 API v1", () => {
  it("목록·상세·파일 요청은 조회 예산을 한 번씩만 쓴다", async () => {
    for (const call of [0, 1, 2]) {
      state.reserve.mockClear();
      expect((await requests[call]()).status).toBe(200);
      expect(state.reserve).toHaveBeenCalledTimes(1);
    }
  });

  it("예산 초과는 429와 Retry-After로 응답한다", async () => {
    state.reserve.mockRejectedValue(new ResourceReadRateLimitError(30));
    for (const response of await Promise.all(calls())) {
      expect(response.status).toBe(429);
      expect(response.headers.get("retry-after")).toBe("30");
    }
    expect(state.page).not.toHaveBeenCalled();
    state.reserve.mockReset();
  });

  it.each([
    ["무인증", null, 401],
    ["승인 대기", { user: { id, role: "PENDING" } }, 403],
  ] as const)("%s 요청은 문서 조회 없이 거부한다", async (_, session, status) => {
    state.session = session;
    for (const response of await Promise.all(calls())) expect(response.status).toBe(status);
    expect(state.page).not.toHaveBeenCalled();
    expect(state.download).not.toHaveBeenCalled();
  });

  it("기능이 꺼져 있으면 문서 테이블을 조회하지 않고 404다", async () => {
    vi.stubEnv("CLASS_LOG_DOCUMENTS_ENABLED", "false");
    for (const response of await Promise.all(calls())) expect(response.status).toBe(404);
    expect(state.page).not.toHaveBeenCalled();
    expect(state.item).not.toHaveBeenCalled();
    expect(state.download).not.toHaveBeenCalled();
  });

  it("목록은 기수·페이지를 전달하고 비공개 무저장으로 응답한다", async () => {
    const response = await listGet(new Request(`${base}?page=2&pageSize=5&cohortId=${id}`));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(state.page).toHaveBeenCalledWith({ limit: 5, offset: 5, cohortId: id });
    expect((await response.json()).classLogs).toEqual([summary]);
  });

  it("잘못된 query와 UUID는 400이다", async () => {
    for (const query of ["?q=a", "?page=0", "?page=1&page=2", "?cohortId=1"]) {
      expect((await listGet(new Request(base + query))).status).toBe(400);
    }
    const bad = { params: Promise.resolve({ id: "x" }) };
    expect((await detailGet(new Request(`${base}/x`), bad)).status).toBe(400);
  });

  it("파일은 첨부 스트림으로만 전달하고 저장 위치를 노출하지 않는다", async () => {
    const response = await fileGet(new Request(`${base}/files/${id}`), params);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toContain("attachment");
    expect(response.headers.get("content-type")).toBe("application/octet-stream");
    expect(response.headers.get("location")).toBeNull();
    expect(await response.text()).toBe("abc");
  });

  it("확정본에 속하지 않는 파일과 저장소 장애를 구분한다", async () => {
    state.download.mockResolvedValue(null);
    expect((await fileGet(new Request(`${base}/files/${id}`), params)).status).toBe(404);
    state.download.mockResolvedValue({ fileName: "a.pdf", byteSize: 3, format: "PDF" });
    state.object.mockRejectedValue(new Error("https://private.example/secret"));
    const response = await fileGet(new Request(`${base}/files/${id}`), params);
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("secret");
  });
});
