/** 로컬 PDF·한글 문서를 Android VIEW·읽기 권한 또는 iOS 미리보기로 열고 공유 시트로 대체합니다. */
import { Platform } from 'react-native';
import { File } from 'expo-file-system';
import { startActivityAsync } from 'expo-intent-launcher';
import * as Sharing from 'expo-sharing';
import { ApiError } from '../../api/errors';
import { ko } from '../../i18n/ko';
import type { FileSystemPort } from './file-system-port';

// 확장자별 MIME입니다. 여는 앱이 없으면 아래 공유 시트에서 저장할 수 있습니다.
const DOCUMENT_TYPES = {
  hwp: { mimeType: 'application/x-hwp', uti: 'public.data' },
  hwpx: { mimeType: 'application/vnd.hancom.hwpx', uti: 'public.data' },
  pdf: { mimeType: 'application/pdf', uti: 'com.adobe.pdf' },
} as const;

export async function openProtectedFile(uri: string, fs: FileSystemPort): Promise<void> {
  const { mimeType, uti } = /\.hwpx$/i.test(uri) ? DOCUMENT_TYPES.hwpx : /\.hwp$/i.test(uri) ? DOCUMENT_TYPES.hwp : DOCUMENT_TYPES.pdf;
  try {
    if (Platform.OS === 'android') {
      await startActivityAsync('android.intent.action.VIEW', { data: await fs.contentUri(uri), type: mimeType, flags: 1 });
    } else await new File(uri).preview({ mimeType });
  } catch (error) {
    if (!(error instanceof Error)) throw new ApiError({ status: 0, code: 'UNAVAILABLE' });
    if (!await Sharing.isAvailableAsync()) throw new ApiError({ status: 0, code: 'UNAVAILABLE' });
    await Sharing.shareAsync(uri, { mimeType, dialogTitle: ko.files.open, UTI: uti });
  }
}
