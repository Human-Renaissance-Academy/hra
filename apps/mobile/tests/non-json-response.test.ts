/**
 * 프록시·장애 페이지·캡티브 포털처럼 JSON이 아닌 응답을 받는 경계입니다.
 * 원문을 노출하지 않고 ApiError로 바꿔, 세션 복원이 로딩 화면에 멈추지 않는지 확인합니다.
 */
import { createApiClient } from '../src/api/client';
import { ApiError } from '../src/api/errors';
import { createAuthApi } from '../src/auth/auth-api';
import { SessionManager } from '../src/auth/session-manager';
import type { StoredSession } from '../src/auth/types';

// 기기의 Response(RN whatwg-fetch)를 사용합니다. Node 구현은 Jest와 다른 영역의 SyntaxError를 던집니다.
const NodeResponse = globalThis.Response;
beforeAll(() => {
  globalThis.Response = jest.requireActual<{ Response: typeof Response }>('whatwg-fetch').Response;
});
afterAll(() => { globalThis.Response = NodeResponse; });

const html = (status: number) =>
  new Response('<html><body>로그인하세요</body></html>', { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
const clientFor = (response: () => Response) =>
  createApiClient({ baseUrl: 'https://example.test', fetch: async () => response() });

test.each([
  [200, 'UNAVAILABLE'],
  [502, 'UNAVAILABLE'],
  [401, 'UNAUTHENTICATED'],
] as const)('%i HTML 응답은 %s ApiError가 된다', async (status, code) => {
  const failure = await clientFor(() => html(status)).GET('/api/v1/me').catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(ApiError);
  expect(failure).toMatchObject({ code });
});

test('저장된 세션 복원 중 200 HTML을 받아도 로딩에 머물지 않고 세션을 보존한다', async () => {
  const saved: StoredSession = {
    refreshToken: 'fake-refresh',
    refreshTokenExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    user: { id: 'user-1', name: '합성 회원', role: 'MEMBER' },
  };
  const clear = jest.fn(async () => undefined);
  const manager = new SessionManager({
    api: createAuthApi(clientFor(() => html(200))),
    store: { read: async () => saved, write: async () => undefined, clear },
  });
  await manager.restore();
  expect(manager.getSnapshot()).toMatchObject({ status: 'signedIn', error: { code: 'UNAVAILABLE' } });
  expect(clear).not.toHaveBeenCalled();
});
