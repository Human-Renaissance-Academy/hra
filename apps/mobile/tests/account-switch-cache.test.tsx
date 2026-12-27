/** 계정 전환 캐시 격리입니다. 세션 만료(갱신 401) 뒤 다른 계정이 이전 계정의 조회 결과를 보지 못해야 합니다. */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, render } from '@testing-library/react-native';
import { Text } from 'react-native';
import { ApiError } from '../src/api/errors';
import { AuthProvider } from '../src/auth/auth-provider';
import { SessionManager } from '../src/auth/session-manager';
import { createQueryClient } from '../src/query/client';
import { fakeApi, MemoryStore } from './auth-fixtures';

test('갱신 401로 끝난 세션의 쿼리 캐시는 다음 계정 로그인 뒤에도 남지 않는다', async () => {
  // Given: 첫 계정의 비공개 조회 결과가 캐시에 있다.
  const api = fakeApi();
  const manager = new SessionManager({ api, store: new MemoryStore() });
  const client = createQueryClient();
  const view = await render(<QueryClientProvider client={client}><AuthProvider manager={manager}><Text>앱</Text></AuthProvider></QueryClientProvider>);
  await act(async () => { await manager.login('first@example.test', 'fake-password'); });
  client.setQueryData(['assignments', 'first'], { title: '첫 계정 과제' });
  api.refresh.mockRejectedValue(new ApiError({ status: 401, code: 'UNAUTHENTICATED' }));
  // When: 서버가 세션을 만료시키고 다른 계정이 로그인한다.
  await act(async () => { await manager.refresh().catch(() => undefined); });
  expect(manager.getSnapshot().status).toBe('signedOut');
  await act(async () => { await manager.login('second@example.test', 'fake-password'); });
  // Then
  expect(client.getQueryData(['assignments', 'first'])).toBeUndefined();
  await view.unmount();
  client.clear();
});
