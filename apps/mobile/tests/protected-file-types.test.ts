/** 보호 파일의 형식별 계약입니다. 한글(HWP·HWPX) 원본의 MIME·확장자와 문서가 아닌 응답 거부를 확인합니다. */
import { Platform } from 'react-native';
import { startActivityAsync } from 'expo-intent-launcher';
import * as Sharing from 'expo-sharing';
import { downloadProtectedFile } from '../src/features/files/download-protected-file';
import { openProtectedFile } from '../src/features/files/open-file';
import { memoryFiles } from './file-fixtures';

jest.mock('expo-intent-launcher', () => ({ startActivityAsync: jest.fn(async () => ({})) }));
jest.mock('expo-sharing', () => ({ isAvailableAsync: jest.fn(async () => true), shareAsync: jest.fn(async () => undefined) }));
jest.mock('expo-file-system', () => ({ File: jest.fn() }));

const platform = Platform.OS;
beforeEach(() => { jest.clearAllMocks(); Platform.OS = 'android'; });
afterAll(() => { Platform.OS = platform; });

const types = [
  ['pdf', 'application/pdf'],
  ['hwp', 'application/x-hwp'],
  ['HWPX', 'application/vnd.hancom.hwpx'],
] as const;

test.each(types)('%s 파일은 해당 MIME으로 Android 뷰어에 전달한다', async (extension, mimeType) => {
  // Given
  const { fs } = memoryFiles();
  // When
  await openProtectedFile(`cache://일지.${extension}`, fs);
  // Then
  expect(startActivityAsync).toHaveBeenCalledWith('android.intent.action.VIEW', { data: `content://일지.${extension}`, type: mimeType, flags: 1 });
});

test.each(types)('%s 뷰어가 없으면 같은 MIME으로 공유 시트를 연다', async (extension, mimeType) => {
  // Given
  const { fs } = memoryFiles();
  jest.mocked(startActivityAsync).mockRejectedValueOnce(new TypeError('no viewer'));
  // When
  await openProtectedFile(`cache://일지.${extension}`, fs);
  // Then
  expect(Sharing.shareAsync).toHaveBeenCalledWith(`cache://일지.${extension}`, expect.objectContaining({ mimeType }));
});

test('뷰어도 공유도 없으면 이용 불가 오류를 반환한다', async () => {
  // Given
  const { fs } = memoryFiles();
  jest.mocked(startActivityAsync).mockRejectedValueOnce(new TypeError('no viewer'));
  jest.mocked(Sharing.isAvailableAsync).mockResolvedValueOnce(false);
  // When / Then
  await expect(openProtectedFile('cache://일지.hwp', fs)).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  expect(Sharing.shareAsync).not.toHaveBeenCalled();
});

test('한글 원본은 octet-stream 응답을 지정한 확장자로 저장한다', async () => {
  // Given
  const { fs, files } = memoryFiles();
  const response = new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'application/octet-stream' } });
  // When
  const result = await downloadProtectedFile({ fs, request: async () => response, fileNameHint: '일지.pdf', extension: 'hwpx' });
  // Then
  expect(result.fileName).toBe('일지.hwpx');
  expect(files.size).toBe(1);
});

test.each(['text/html; charset=utf-8', 'application/json'])('성공 상태라도 %s 응답은 문서로 저장하지 않는다', async (type) => {
  // Given: 인증 화면·오류 본문처럼 문서가 아닌 200 응답
  const { fs, files } = memoryFiles();
  const response = new Response('<html></html>', { status: 200, headers: { 'content-type': type } });
  // When / Then
  await expect(downloadProtectedFile({ fs, request: async () => response, fileNameHint: '자료' }))
    .rejects.toMatchObject({ code: 'UNAVAILABLE' });
  expect(files.size).toBe(0);
});
