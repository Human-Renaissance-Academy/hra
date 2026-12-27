/**
 * 역할: 하단 탭 바가 시스템 탐색 영역만큼 높이와 하단 여백을 함께 확보하는지 확인하는 회귀 테스트
 * 사용 위치: apps/mobile/tests/tab-bar-inset.test.tsx
 */
import { render } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';
import TabLayout from '../app/(app)/(tabs)/_layout';

let mockBottom = 0;
let mockTabBarStyle: StyleProp<ViewStyle>;
let mockFontScale = 1;

jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({ width: 411, height: 914, scale: 2.625, fontScale: mockFontScale }),
}));

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, left: 0, bottom: mockBottom }),
}));

jest.mock('expo-router', () => {
  function Tabs({ screenOptions }: { screenOptions: { tabBarStyle: StyleProp<ViewStyle> } }) {
    mockTabBarStyle = screenOptions.tabBarStyle;
    return null;
  }
  Tabs.Screen = function Screen() {
    return null;
  };
  return { Tabs };
});

test.each([0, 48])('하단 시스템 영역 %i 를 높이와 여백에 모두 더한다', async (bottom) => {
  mockBottom = bottom;
  mockFontScale = 1;
  await render(<TabLayout />);
  const style = StyleSheet.flatten(mockTabBarStyle);
  expect(style?.height).toBe(66 + bottom);
  expect(style?.paddingBottom).toBe(4 + bottom);
});

test.each([
  [1, 66],
  [1.3, 72],
])('글꼴 배율 %f 에서 탭 바 높이는 %i 이다', async (fontScale, height) => {
  mockBottom = 0;
  mockFontScale = fontScale;
  await render(<TabLayout />);
  expect(StyleSheet.flatten(mockTabBarStyle)?.height).toBe(height);
});
