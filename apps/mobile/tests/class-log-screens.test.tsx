/**
 * 역할: 수업일지 목록·상세(#637)의 분류 전환, 비활성 안내, 파일 열기 확장자, 공유 주소 검증
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { Share } from 'react-native';
import ResourcesScreen from '../app/(app)/(tabs)/resources';
import { ApiError } from '../src/api/errors';
import { AuthContext } from '../src/auth/auth-context';
import { getApiClient } from '../src/auth/runtime';
import { trackTransfer } from '../src/features/account/account-runtime';
import { ClassLogDetailScreenView } from '../src/features/class-logs/class-log-detail-screen';
import { classLogStrings } from '../src/features/class-logs/strings';
import { downloadProtectedFile, sanitizeFileName } from '../src/features/files/download-protected-file';
import { createExpoFileSystemPort } from '../src/features/files/expo-file-system-port';
import { openProtectedFile } from '../src/features/files/open-file';
import { createProtectedRequest } from '../src/features/files/protected-request';
import { createQueryClient } from '../src/query/client';
import { memoryFiles } from './file-fixtures';
import { authValue } from './screen-fixtures';

jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('../src/auth/runtime', () => ({ getApiClient: jest.fn(), getSessionManager: jest.fn() }));
jest.mock('../src/features/account/account-runtime', () => ({ trackTransfer: jest.fn(), ready: jest.fn() }));
jest.mock('../src/config/env', () => ({ getApiBaseUrl: () => 'https://hra.example' }));
jest.mock('../src/features/files/expo-file-system-port', () => ({ createExpoFileSystemPort: jest.fn() }));
jest.mock('../src/features/files/download-protected-file', () => ({
  ...jest.requireActual('../src/features/files/download-protected-file'),
  downloadProtectedFile: jest.fn(),
}));
jest.mock('../src/features/files/open-file', () => ({ openProtectedFile: jest.fn() }));
jest.mock('../src/features/files/protected-request', () => ({ createProtectedRequest: jest.fn() }));

const mockGet = jest.fn();
let client: ReturnType<typeof createQueryClient>;
const summary = {
  id: 'log-1', title: '합성 일지', cohortId: 'c1', cohortName: '20기', classDay: '2026-11-21',
  weekNumber: 11, hasPdf: true, hangulFormat: 'HWPX',
};
const file = { id: 'f-1', format: 'HWPX', byteSize: 3, fileName: '일지.hwpx', uploadedAt: '2026-11-22T00:00:00.000Z' };

function renderWithAuth(node: ReactElement, existing?: ReturnType<typeof createQueryClient>) {
  client = existing ?? createQueryClient();
  const auth = authValue({ status: 'signedIn', user: { id: 'u1', name: '회원', role: 'MEMBER' }, role: 'MEMBER', isPending: false });
  return render(
    <QueryClientProvider client={client}><AuthContext.Provider value={auth}>{node}</AuthContext.Provider></QueryClientProvider>,
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  mockGet.mockReset();
  jest.mocked(getApiClient).mockReturnValue({ GET: mockGet } as unknown as ReturnType<typeof getApiClient>);
  jest.mocked(createExpoFileSystemPort).mockReturnValue(memoryFiles().fs);
  jest.mocked(trackTransfer).mockImplementation(() => () => undefined);
});
afterEach(() => client.clear());

test('자료 탭에서 수업일지로 전환하면 주차 목록을 보여준다', async () => {
  mockGet.mockImplementation(async (path: string) => ({
    data: path.endsWith('class-logs')
      ? { classLogs: [summary], cohorts: [], page: { page: 1, hasNextPage: false } }
      : { guidebooks: [], page: { page: 1, hasNextPage: false } },
  }));
  const view = await renderWithAuth(<ResourcesScreen />);
  await fireEvent.press(view.getByTestId('resources-segment-classLogs'));
  await waitFor(() => expect(view.getByText('20기 · 11주차 수업일지')).toBeTruthy());
  await view.unmount();
});

test('상세에 다녀와 탭이 다시 만들어져도 분류를 유지한다', async () => {
  mockGet.mockImplementation(async (path: string) => ({
    data: path.endsWith('class-logs')
      ? { classLogs: [summary], cohorts: [], page: { page: 1, hasNextPage: false } }
      : { guidebooks: [], page: { page: 1, hasNextPage: false } },
  }));
  const first = await renderWithAuth(<ResourcesScreen />);
  const shared = client;
  await fireEvent.press(first.getByTestId('resources-segment-classLogs'));
  await first.unmount();
  const second = await renderWithAuth(<ResourcesScreen />, shared);
  await waitFor(() => expect(second.getByText('20기 · 11주차 수업일지')).toBeTruthy());
  await second.unmount();
});

test('기능이 꺼진 서버에서는 제공 전 안내만 보여준다', async () => {
  mockGet.mockImplementation(async (path: string) => {
    if (path.endsWith('class-logs')) throw new ApiError({ status: 404, code: 'NOT_FOUND' });
    return { data: { guidebooks: [], page: { page: 1, hasNextPage: false } } };
  });
  const view = await renderWithAuth(<ResourcesScreen />);
  await fireEvent.press(view.getByTestId('resources-segment-classLogs'));
  await waitFor(() => expect(view.getByText(classLogStrings.notProvided)).toBeTruthy());
  await view.unmount();
});

test('한글 원본은 해당 확장자로 내려받아 열고 공유에는 웹 상세 주소만 쓴다', async () => {
  mockGet.mockResolvedValue({
    data: { classLog: summary, revisions: [{ version: 1, changeNote: null, createdAt: file.uploadedAt, pdf: null, hangul: file }] },
  });
  jest.mocked(downloadProtectedFile).mockResolvedValue({ uri: 'cache://일지.hwpx', fileName: '일지.hwpx', sizeBytes: 3 });
  const share = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction', activityType: undefined });
  const view = await renderWithAuth(<ClassLogDetailScreenView id="log-1" />);
  await waitFor(() => expect(view.getByTestId('class-log-file-1-HWPX')).toBeTruthy());
  await fireEvent.press(view.getByTestId('class-log-file-1-HWPX'));
  await waitFor(() => expect(openProtectedFile).toHaveBeenCalled());
  expect(jest.mocked(downloadProtectedFile).mock.calls[0]![0].extension).toBe('hwpx');
  expect(createProtectedRequest).toHaveBeenCalledWith(expect.anything(), { kind: 'classLog', id: 'f-1' });
  await fireEvent.press(view.getByTestId('class-log-share'));
  expect(share).toHaveBeenCalledWith({ message: 'https://hra.example/resources/log-1' });
  await view.unmount();
});

test('파일 이름은 지정한 확장자 하나만 가진다', () => {
  expect(sanitizeFileName('../일지.PDF.hwp', 'hwp')).toBe('_일지_PDF.hwp');
  expect(sanitizeFileName('일지.hwpx', 'hwpx')).toBe('일지.hwpx');
});
