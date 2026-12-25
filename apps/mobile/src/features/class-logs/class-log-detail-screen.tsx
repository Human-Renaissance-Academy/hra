/**
 * 역할: 수업일지 상세(수정본 이력·PDF/한글 원본 열기·웹 링크 공유)
 * 사용 위치: app/(app)/class-logs/[id].tsx
 * 화면을 벗어나면 진행 중인 전송을 중단합니다. 파일은 보호 캐시에 저장되고 로그아웃 때 지워집니다.
 */
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Share, StyleSheet, View } from 'react-native';
import { getApiClient } from '../../auth/runtime';
import { useAuth } from '../../auth/use-auth';
import { getApiBaseUrl } from '../../config/env';
import { theme } from '../../theme';
import {
  AppText, Button, Card, ErrorState, InlineBanner, Screen, SkeletonList,
} from '../../ui';
import { ready, trackTransfer } from '../account/account-runtime';
import { downloadProtectedFile } from '../files/download-protected-file';
import { createExpoFileSystemPort } from '../files/expo-file-system-port';
import { openProtectedFile } from '../files/open-file';
import { createProtectedRequest } from '../files/protected-request';
import { mapResourceErrorToKorean } from '../resources/download-state';
import { classLogErrorMessage, classLogWebUrl, fetchClassLog } from './class-logs-api';
import type { ClassLogFile } from './class-logs-api';
import { classLogStrings } from './strings';

type Transfer = { readonly fileId: string; readonly message?: string };

/** 한 번에 한 파일만 내려받고 엽니다. */
function useClassLogFile() {
  const [transfer, setTransfer] = useState<Transfer | null>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  const open = async (file: ClassLogFile) => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    const release = trackTransfer(controller);
    setTransfer({ fileId: file.id });
    let stage: 'download' | 'open' = 'download';
    try {
      const fs = createExpoFileSystemPort();
      const downloaded = await downloadProtectedFile({
        fs,
        ready,
        fileNameHint: file.fileName,
        extension: file.format === 'PDF' ? 'pdf' : file.format === 'HWP' ? 'hwp' : 'hwpx',
        signal: controller.signal,
        request: createProtectedRequest(getApiClient(), { kind: 'classLog', id: file.id }),
      });
      if (controller.signal.aborted) return void (await fs.delete(downloaded.uri));
      stage = 'open';
      await openProtectedFile(downloaded.uri, fs);
      setTransfer(null);
    } catch (error) {
      if (controller.signal.aborted) return;
      const mapped = mapResourceErrorToKorean(error, stage);
      setTransfer({ fileId: file.id, message: mapped.code === 'NO_VIEWER' ? classLogStrings.noViewer : mapped.message });
    } finally {
      release();
      active.current = null;
      if (controller.signal.aborted) setTransfer(null);
    }
  };

  return { transfer, open, cancel: () => active.current?.abort() };
}

export function ClassLogDetailScreenView({ id }: { readonly id: string }) {
  const { status, user } = useAuth();
  const { transfer, open, cancel } = useClassLogFile();
  const query = useQuery({
    queryKey: ['resources', 'class-log', user?.id ?? 'anonymous', id] as const,
    enabled: status === 'signedIn' && id.length > 0,
    queryFn: ({ signal }) => fetchClassLog(id, signal),
  });

  if (query.isError || !id) {
    return (
      <Screen padding="md" edges={['bottom', 'left', 'right']}>
        <ErrorState
          testID="class-log-error"
          message={classLogErrorMessage(query.error, classLogStrings.notFound)}
          onRetry={() => void query.refetch()}
        />
      </Screen>
    );
  }
  if (query.isPending) {
    return (
      <Screen padding="md" edges={['bottom', 'left', 'right']}>
        <SkeletonList count={2} accessibilityLabel={classLogStrings.loading} />
      </Screen>
    );
  }

  const { classLog, revisions } = query.data;
  const busy = transfer !== null && !transfer.message;

  return (
    <Screen scroll padding="md" edges={['bottom', 'left', 'right']}>
      <View style={styles.header}>
        <AppText variant="title" selectable>{classLogStrings.rowTitle(classLog.cohortName, classLog.weekNumber)}</AppText>
        <AppText variant="bodySmall" tone="secondary">{classLogStrings.classDay(classLog.classDay)}</AppText>
        <AppText selectable>{classLog.title}</AppText>
      </View>
      {revisions.map((revision, index) => (
        <Card key={revision.version} variant="outlined" padding="md" style={styles.revision}>
          <AppText variant="label">{index === 0 ? classLogStrings.latest : classLogStrings.previous(revision.version)}</AppText>
          {revision.changeNote ? <AppText variant="bodySmall" tone="secondary">{revision.changeNote}</AppText> : null}
          {[revision.pdf, revision.hangul].map((file) =>
            file ? (
              <View key={file.id} style={styles.file}>
                <Button
                  testID={`class-log-file-${revision.version}-${file.format}`}
                  variant={index === 0 ? 'primary' : 'secondary'}
                  label={file.format === 'PDF' ? classLogStrings.openPdf : classLogStrings.openHangul(file.format)}
                  accessibilityHint={file.fileName}
                  disabled={busy}
                  onPress={() => void open(file)}
                />
                {transfer?.fileId === file.id && transfer.message ? (
                  <InlineBanner tone="danger" message={transfer.message} />
                ) : null}
                {transfer?.fileId === file.id && !transfer.message ? (
                  <View style={styles.progress}>
                    <AppText variant="bodySmall" tone="secondary">{classLogStrings.downloading}</AppText>
                    <Button size="sm" variant="ghost" label={classLogStrings.cancel} onPress={cancel} />
                  </View>
                ) : null}
              </View>
            ) : null,
          )}
        </Card>
      ))}
      <Button
        testID="class-log-share"
        variant="secondary"
        leadingIcon="share-outline"
        label={classLogStrings.share}
        accessibilityHint={classLogStrings.shareHint}
        onPress={() => void Share.share({ message: classLogWebUrl(getApiBaseUrl(), classLog.id) })}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: { gap: theme.spacing.xs, marginBottom: theme.spacing.md },
  revision: { gap: theme.spacing.sm, marginBottom: theme.spacing.s3 },
  file: { gap: theme.spacing.xs },
  progress: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
});
