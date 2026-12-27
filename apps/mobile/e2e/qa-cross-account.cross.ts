/**
 * 계정 전환 때 앱의 실제 계정 수명 코드(account-runtime)가 이전 사용자의 파일·재개 기록을 지우는지 확인합니다.
 * 네이티브 저장소(SecureStore·파일 시스템)만 메모리·임시 폴더로 바꾼 Node 검증이며 실기기 검증이 아닙니다.
 */
import { randomUUID } from 'node:crypto';
import { readdirSync, rmSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApiError } from '../src/api/errors';
import { getApiClient, getSessionManager } from '../src/auth/runtime';
import { getResumeStore, ready, startAccountLifecycle } from '../src/features/account/account-runtime';
import { downloadProtectedFile } from '../src/features/files/download-protected-file';
import { createExpoFileSystemPort } from '../src/features/files/expo-file-system-port';
import { createProtectedRequest } from '../src/features/files/protected-request';
import { createBlobUploader, createFetchBlobTransport } from '../src/features/submission/blob-upload';
import { runSubmitFlow } from '../src/features/submission/submit-flow';
import { createSubmissionApi } from '../src/features/submission/submission-api';
import { assignment, live, member, password, sql } from './support';

const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  getItemAsync: async (key: string) => mockSecure.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => { mockSecure.set(key, value); },
  deleteItemAsync: async (key: string) => { mockSecure.delete(key); },
}), { virtual: true });

let mockCache = '';
jest.mock('../src/features/files/expo-file-system-port', () => ({
  createExpoFileSystemPort: () => {
    const fs = jest.requireActual<typeof import('node:fs')>('node:fs');
    const os = jest.requireActual<typeof import('node:os')>('node:os');
    mockCache ||= fs.mkdtempSync(`${os.tmpdir()}/qa-cross-cache-`);
    return jest.requireActual<typeof import('./node-files')>('./node-files').nodeFiles(mockCache);
  },
}));
jest.mock('../src/features/files/submission-files', () => ({ sweepSubmissionFiles: async () => undefined }));

const peer = 'peer-a@academic-g1.invalid';
const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n');
const errors: ApiError[] = [];

live('모바일 계정 전환', () => {
  let stop: () => void;
  beforeAll(() => { stop = startAccountLifecycle((error) => errors.push(error)); });
  afterAll(() => { stop(); if (mockCache) rmSync(mockCache, { recursive: true, force: true }); });
  beforeEach(async () => { await sql('TRUNCATE rate_limit_events'); });

  for (const path of ['logout', 'direct'] as const) {
    it(`MOBILE_QA_ACCOUNT_SWITCH_${path.toUpperCase()}`, async () => {
      const session = getSessionManager();
      await session.login(member, password);
      const userA = session.getSnapshot().user?.id ?? '';
      await ready();

      // A: 실제 제출을 최종화 직전에 끊어 재개 기록을 남기고, 다른 과제를 제출해 보호 파일을 받습니다.
      const api = createSubmissionApi(getApiClient());
      const input = join(tmpdir(), `qa-cross-${randomUUID()}.pdf`);
      await writeFile(input, pdf);
      const upload = createBlobUploader({ now: Date.now, generateId: randomUUID,
        transport: createFetchBlobTransport((url, init) => fetch(url, init), async (file) => new Blob([await readFile(file)])) });
      const deps = { api, store: getResumeStore(userA), upload, now: Date.now, generateId: randomUUID };
      const file = { uri: input, name: '계정 A.pdf', sizeBytes: pdf.length, mimeType: 'application/pdf' as const };
      const done = await runSubmitFlow(deps, { kind: 'new', assignmentId: await assignment(), file });
      if (done.kind !== 'success') throw new Error('MOBILE_QA_SUBMIT');
      const target = { kind: 'submission' as const, submissionId: done.submission.submissionId, fileId: done.submission.file.fileId };
      await downloadProtectedFile({ fs: createExpoFileSystemPort(), ready, fileNameHint: 'A.pdf',
        request: createProtectedRequest(getApiClient(), target) });
      const pendingId = await assignment();
      const interrupted = await runSubmitFlow({ ...deps, api: { ...api, finalize: async () => {
        throw new ApiError({ status: 0, code: 'NETWORK' });
      } } }, { kind: 'new', assignmentId: pendingId, file });
      expect(interrupted).toMatchObject({ kind: 'error', canResume: true });
      const staleStore = getResumeStore(userA);
      expect(await staleStore.read()).not.toBeNull();
      expect([...mockSecure.keys()].some((key) => key.includes(userA))).toBe(true);
      expect(readdirSync(mockCache).length).toBe(1);

      // 전환
      if (path === 'logout') await session.logout();
      await session.login(peer, password);
      await ready();
      const userB = session.getSnapshot().user?.id ?? '';
      expect(userB).not.toBe(userA);

      expect(readdirSync(mockCache)).toEqual([]);
      expect([...mockSecure.keys()].some((key) => key.includes(userA))).toBe(false);
      await expect(staleStore.read()).rejects.toMatchObject({ status: 401 });
      expect(await getResumeStore(userB).read()).toBeNull();
      await expect(downloadProtectedFile({ fs: createExpoFileSystemPort(), ready, fileNameHint: 'A.pdf',
        request: createProtectedRequest(getApiClient(), target) })).rejects.toMatchObject({ status: 404 });
      const mine = await getApiClient().GET('/api/v1/assignments/{id}/submission', { params: { path: { id: pendingId } } });
      expect(mine.data?.submission).toBeNull();
      expect(errors).toEqual([]);
      rmSync(input, { force: true });
      await session.logout();
    });
  }
});
