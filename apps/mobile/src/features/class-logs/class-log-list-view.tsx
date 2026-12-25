/**
 * 역할: 자료 탭의 수업일지 목록(기수 선택·최신 수업일 순)
 * 사용 위치: src/features/resources/resources-screen.tsx
 */
import { useInfiniteQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { FlatList, RefreshControl, StyleSheet, View } from 'react-native';
import { useAuth } from '../../auth/use-auth';
import { theme } from '../../theme';
import {
  AppText, Button, Card, EmptyState, ErrorState, ListRow, Screen, SkeletonList, useRefresh,
} from '../../ui';
import { classLogErrorMessage, fetchClassLogsPage } from './class-logs-api';
import { classLogStrings } from './strings';

export function ClassLogListView({ segments }: { readonly segments: ReactNode }) {
  const router = useRouter();
  const { status, user, isPending } = useAuth();
  const [cohortId, setCohortId] = useState<string | null>(null);
  const query = useInfiniteQuery({
    queryKey: ['resources', 'class-logs', user?.id ?? 'anonymous', cohortId] as const,
    initialPageParam: 1,
    enabled: status === 'signedIn' && !isPending,
    queryFn: ({ pageParam, signal }) => fetchClassLogsPage(pageParam, cohortId, signal),
    getNextPageParam: (last) => (last.page.hasNextPage ? last.page.page + 1 : undefined),
  });
  const { refreshControlProps } = useRefresh(() => query.refetch());

  // 페이지 사이에 새 일지가 등록돼도 같은 항목이 두 번 보이지 않게 합니다.
  const items = [...new Map((query.data?.pages ?? []).flatMap((page) => page.classLogs).map((item) => [item.id, item])).values()];
  const cohorts = query.data?.pages[0]?.cohorts ?? [];

  const header = (
    <View style={styles.header}>
      <AppText variant="title">{classLogStrings.title}</AppText>
      {segments}
      {cohorts.length > 1 ? (
        <View style={styles.cohorts}>
          {[{ id: null, name: classLogStrings.allCohorts }, ...cohorts].map((cohort) => (
            <Button
              key={cohort.id ?? 'all'}
              size="sm"
              variant={cohortId === cohort.id ? 'primary' : 'secondary'}
              accessibilityState={{ selected: cohortId === cohort.id }}
              label={cohort.name}
              onPress={() => setCohortId(cohort.id)}
            />
          ))}
        </View>
      ) : null}
    </View>
  );

  if (query.isPending) {
    return (
      <Screen padding="md" testID="class-logs-loading">
        {header}
        <SkeletonList count={4} reduceMotion accessibilityLabel={classLogStrings.loading} />
      </Screen>
    );
  }

  if (query.isError && items.length === 0) {
    return (
      <Screen padding="md" testID="class-logs-error">
        {header}
        <ErrorState
          testID="class-logs-error-state"
          message={classLogErrorMessage(query.error, classLogStrings.notProvided)}
          retrying={query.isRefetching}
          onRetry={() => void query.refetch()}
        />
      </Screen>
    );
  }

  return (
    <Screen scroll={false} padding="none" testID="class-logs-screen">
      <FlatList
        data={items}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.list}
        refreshControl={<RefreshControl {...refreshControlProps} />}
        ListHeaderComponent={header}
        ItemSeparatorComponent={() => <View style={styles.separator} />}
        ListEmptyComponent={
          <EmptyState icon="folder-open-outline" title={classLogStrings.emptyTitle} description={classLogStrings.emptyDescription} />
        }
        renderItem={({ item }) => {
          const formats = [item.hasPdf ? 'PDF' : null, item.hangulFormat].filter(Boolean).join(' · ');
          return (
            <Card variant="outlined" padding="none">
              <ListRow
                testID={`class-log-row-${item.id}`}
                leadingIcon="document-text-outline"
                title={classLogStrings.rowTitle(item.cohortName, item.weekNumber)}
                subtitle={`${classLogStrings.classDay(item.classDay)} · ${item.title}`}
                meta={formats}
                onPress={() => router.push({ pathname: '/class-logs/[id]', params: { id: item.id } })}
              />
            </Card>
          );
        }}
        ListFooterComponent={
          query.hasNextPage ? (
            <Button
              variant="secondary"
              label={classLogStrings.loadMore}
              loading={query.isFetchingNextPage}
              onPress={() => void query.fetchNextPage()}
              style={styles.more}
            />
          ) : undefined
        }
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: { marginBottom: theme.spacing.sm, gap: theme.spacing.sm },
  cohorts: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.spacing.sm },
  list: { padding: theme.spacing.md, flexGrow: 1 },
  separator: { height: theme.spacing.s3 },
  more: { marginTop: theme.spacing.md },
});
