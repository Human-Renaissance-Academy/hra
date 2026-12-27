/**
 * 역할: 헤더가 있는 탭 화면이 상단 안전 영역을 중복해서 넣지 않는지 확인하는 회귀 테스트
 * 사용 위치: apps/mobile/tests/tab-inset.test.tsx
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const tabScreens = [
  'app/(app)/(tabs)/index.tsx',
  'app/(app)/(tabs)/profile.tsx',
  'src/features/schedule/components/schedule-screen.tsx',
  'src/features/resources/resources-screen.tsx',
  'src/features/class-logs/class-log-list-view.tsx',
];

const read = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8');

test.each(tabScreens)('%s 의 모든 Screen 은 좌우 안전 영역만 사용한다', (path) => {
  const source = read(path);
  const screens = source.match(/<Screen\b/g) ?? [];
  expect(screens.length).toBeGreaterThan(0);
  expect(source.match(/edges=\{\['left', 'right'\]\}/g) ?? []).toHaveLength(screens.length);
});

test('루트 레이아웃은 알림이 없을 때 상단 여백을 만들지 않는다', () => {
  expect(read('app/_layout.tsx')).not.toContain('SafeAreaView');
});
