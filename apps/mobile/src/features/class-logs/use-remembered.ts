/**
 * 역할: 상세 화면에 다녀와도 자료 탭의 선택(분류·기수)이 유지되게 하는 화면 밖 상태
 * 탭 화면은 상세로 이동하면 다시 만들어지므로 QueryClient별·사용자별로 메모리에만 보관합니다.
 */
import { useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { useState } from 'react';

const memory = new WeakMap<QueryClient, Map<string, unknown>>();

export function useRemembered<T>(key: string, initial: T): [T, (value: T) => void] {
  const client = useQueryClient();
  const values = memory.get(client) ?? new Map<string, unknown>();
  memory.set(client, values);
  const [value, setValue] = useState<T>(() => (values.has(key) ? (values.get(key) as T) : initial));
  return [value, (next: T) => { values.set(key, next); setValue(next); }];
}
