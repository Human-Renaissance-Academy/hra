/**
 * 실기기에서 전역 Response는 RN의 whatwg-fetch이며, ArrayBuffer 본문의 text()는 바이트를 Latin-1로 읽습니다.
 * Jest 기본 Response(Node)로는 드러나지 않으므로 같은 구현을 전역에 두고 한글 JSON을 확인합니다.
 */
import { createTimedFetch } from '../src/api/transport';

const NodeResponse = globalThis.Response;
beforeAll(() => {
  const { Response: NativeResponse } = jest.requireActual<{ Response: typeof Response }>('whatwg-fetch');
  globalThis.Response = NativeResponse;
});
afterAll(() => { globalThis.Response = NodeResponse; });

test.each([200, 401])('%i JSON 응답의 한글을 UTF-8로 보존한다', async (status) => {
  // Given: 네이티브 fetch처럼 UTF-8 바이트를 스트림으로 주는 응답
  const body = { name: '합성 회원', title: '격리 공지' };
  const send = createTimedFetch(async () => new NodeResponse(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
  // When
  const response = await send(new Request('https://hra.example/api/v1/me'));
  // Then
  await expect(response.json()).resolves.toEqual(body);
});
