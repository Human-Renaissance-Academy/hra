/**
 * 역할: 수업일지 상세(/class-logs/[id]) 스택 네비게이션 헤더 레이아웃
 * 사용 위치: app/(app)/class-logs/_layout.tsx
 * 주요 기능:
 * - 수업일지 상세의 한국어 상단 헤더 및 뒤로가기 버튼 스타일 구성
 * - 디자인 토큰(theme.colors, theme.typography) 기반 일관된 헤더 적용
 */
import { StyleSheet } from 'react-native';
import { Stack } from 'expo-router';
import { classLogStrings } from '../../../src/features/class-logs/strings';
import { theme } from '../../../src/theme';

export default function ClassLogsStackLayout() {
  return (
    <Stack
      screenOptions={{
        headerStyle: styles.header,
        headerTitleStyle: styles.headerTitle,
        headerTintColor: theme.colors.text,
        headerShadowVisible: false,
        headerBackTitle: classLogStrings.title,
        contentStyle: styles.content,
      }}
    >
      <Stack.Screen
        name="[id]"
        options={{ title: classLogStrings.title }}
      />
    </Stack>
  );
}

const styles = StyleSheet.create({
  header: {
    backgroundColor: theme.colors.background,
  },
  headerTitle: {
    color: theme.colors.text,
    fontSize: theme.typography.subheading.fontSize,
    lineHeight: theme.typography.subheading.lineHeight,
    fontWeight: '700',
  },
  content: {
    backgroundColor: theme.colors.background,
  },
});
