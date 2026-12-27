// @vitest-environment node
/** 가짜 전송 계층으로 Google REST 계약을 검증합니다. 실제 네트워크를 사용하지 않습니다. */
import { createHash, generateKeyPairSync } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { ARCHIVE_COLUMNS } from "@/features/academics/archive/contracts";
import {
  ARCHIVE_GOOGLE_SCOPE,
  createServiceAccountTokenProvider,
} from "@/features/academics/archive/google-auth";
import { createGoogleDriveSource } from "@/features/academics/archive/google-drive-provider";
import type { Transport } from "@/features/academics/archive/google-http";
import { createGoogleSheetsSource } from "@/features/academics/archive/google-sheets-provider";
import { normalizeArchiveRows } from "@/features/academics/archive/metadata-normalizer";
import { FILE_A, FILE_B, ROOT, SUB, driveUrl } from "../fixtures/academic-archive";

const tokens = { getAccessToken: async () => "synthetic-token" };
const json = (body: unknown, status = 200, headers?: Record<string, string>) =>
  new Response(JSON.stringify(body), { status, headers });
const code = (value: string) => ({ code: value });
const noSleep = async () => {};

const content = "synthetic-content";
const md5 = createHash("md5").update(content).digest("hex");
const item = (over: Record<string, unknown> = {}) => ({
  id: FILE_A,
  name: "synthetic.pdf",
  mimeType: "application/pdf",
  size: String(content.length),
  md5Checksum: md5,
  headRevisionId: "rev-1",
  parents: [SUB],
  capabilities: { canDownload: true },
  ...over,
});
const folder = {
  id: SUB,
  name: "f",
  mimeType: "application/vnd.google-apps.folder",
  parents: [ROOT],
};

/** 메타데이터·본문 요청에 응답하는 가짜 Drive */
function drive(
  meta: Record<string, unknown> = item(),
  media: () => Response = () => new Response(content),
  extra: Partial<Parameters<typeof createGoogleDriveSource>[0]> = {},
) {
  const transport = vi.fn<Transport>(async (url) => {
    const parsed = new URL(url);
    if (parsed.searchParams.get("alt") === "media") return media();
    return parsed.pathname.endsWith(SUB) ? json(folder) : json(meta);
  });
  const source = createGoogleDriveSource({
    tokens,
    transport,
    sleep: noSleep,
    rootFolderId: ROOT,
    ...extra,
  });
  return { source, transport };
}

describe("Drive 읽기 전용 공급자", () => {
  it("승인 폴더의 파일을 redirect 없이 GET으로 스트리밍한다", async () => {
    const { source, transport } = drive();
    const opened = await source.openFile(FILE_A);
    expect(await new Response(opened.stream).text()).toBe(content);
    for (const [url, init] of transport.mock.calls) {
      expect(new URL(url).origin).toBe("https://www.googleapis.com");
      expect(init).toMatchObject({ method: "GET", redirect: "manual" });
    }
  });

  it.each([
    ["SHORTCUT_REJECTED", item({ mimeType: "application/vnd.google-apps.shortcut" })],
    ["UNSUPPORTED_TYPE", item({ mimeType: "application/vnd.google-apps.document" })],
    ["OUTSIDE_FOLDER", item({ parents: [] })],
    ["NOT_FOUND", item({ trashed: true })],
    ["PERMISSION_DENIED", item({ capabilities: { canDownload: false } })],
  ])("%s: 본문을 요청하지 않는다", async (expected, meta) => {
    const { source, transport } = drive(meta);
    await expect(source.openFile(FILE_A)).rejects.toMatchObject(code(expected));
    expect(transport.mock.calls.some(([url]) => url.includes("alt=media"))).toBe(false);
  });

  it.each<[string, (id: string) => Response]>([
    ["다른 폴더로 이어지는 상위", () => json({ ...folder, parents: ["synthetic-other-root"] })],
    ["휴지통의 상위", () => json({ ...folder, trashed: true })],
    ["404 상위", () => json({}, 404)],
    ["403 상위", () => json({}, 403)],
  ])("%s는 OUTSIDE_FOLDER이다", async (_name, parent) => {
    const transport = vi.fn<Transport>(async (url) => {
      const id = new URL(url).pathname.split("/").at(-1)!;
      if (id === FILE_A) return json(item());
      if (id === SUB) return parent(id);
      return json({ ...folder, id, parents: [] });
    });
    const source = createGoogleDriveSource({ tokens, transport, rootFolderId: ROOT });
    await expect(source.openFile(FILE_A)).rejects.toMatchObject(code("OUTSIDE_FOLDER"));
    expect(transport.mock.calls.some(([url]) => url.includes("alt=media"))).toBe(false);
  });

  it("깊이 상한을 넘으면 승인 폴더 아래여도 OUTSIDE_FOLDER이다", async () => {
    const second = "synthetic-folder-222";
    const transport: Transport = async (url) => {
      const id = new URL(url).pathname.split("/").at(-1)!;
      if (id === FILE_A) return json(item());
      return json({ ...folder, id, parents: [id === SUB ? second : ROOT] });
    };
    const options = { tokens, transport, rootFolderId: ROOT };
    await expect(createGoogleDriveSource(options).getFile(FILE_A)).resolves.toBeDefined();
    await expect(
      createGoogleDriveSource({ ...options, maxDepth: 1 }).getFile(FILE_A),
    ).rejects.toMatchObject(code("OUTSIDE_FOLDER"));
  });

  it("해시가 다르면 마지막 청크를 내보내지 않는다", async () => {
    const chunks = ["synthetic-", "CONTENT"].map((part) => new TextEncoder().encode(part));
    const media = () =>
      new Response(
        new ReadableStream({
          start(controller) {
            chunks.forEach((chunk) => controller.enqueue(chunk));
            controller.close();
          },
        }),
      );
    const reader = (await drive(item(), media).source.openFile(FILE_A)).stream.getReader();
    expect((await reader.read()).value).toEqual(chunks[0]);
    await expect(reader.read()).rejects.toMatchObject(code("CHANGED"));
  });

  const sha256 = createHash("sha256").update(content).digest("hex");

  it("SHA-256도 대조하고, 승인 당시 SHA-256과 다르면 본문을 요청하지 않는다", async () => {
    const good = drive(item({ sha256Checksum: sha256 }));
    const opened = await good.source.openFile(FILE_A, { expected: { sha256 } });
    expect(await new Response(opened.stream).text()).toBe(content);
    // MD5는 맞아도 SHA-256이 다르면 실패합니다.
    const bad = await drive(item({ sha256Checksum: "0".repeat(64) })).source.openFile(FILE_A);
    await expect(new Response(bad.stream).text()).rejects.toMatchObject(code("CHANGED"));
    const changed = drive(item({ sha256Checksum: sha256 }));
    await expect(
      changed.source.openFile(FILE_A, { expected: { sha256: "1".repeat(64) } }),
    ).rejects.toMatchObject(code("CHANGED"));
    expect(changed.transport.mock.calls.some(([url]) => url.includes("alt=media"))).toBe(false);
  });

  it("해시가 없는 파일은 크기만 확인한다(검증 한계)", async () => {
    const noHash = item({ md5Checksum: undefined });
    const same = "x".repeat(content.length);
    const opened = await drive(noHash, () => new Response(same)).source.openFile(FILE_A);
    expect(await new Response(opened.stream).text()).toBe(same);
    const short = await drive(noHash, () => new Response("x")).source.openFile(FILE_A);
    await expect(new Response(short.stream).text()).rejects.toMatchObject(code("CHANGED"));
    await expect(
      drive(noHash).source.openFile(FILE_A, { expected: { md5 } }),
    ).rejects.toMatchObject(code("CHANGED"));
  });

  it("이동·삭제·권한 철회는 다음 요청에 바로 반영한다", async () => {
    let meta: () => Response = () => json(item({ parents: [ROOT] }));
    let media: () => Response = () => new Response(content);
    const source = createGoogleDriveSource({
      tokens,
      rootFolderId: ROOT,
      transport: async (url) => {
        if (url.includes("alt=media")) return media();
        return new URL(url).pathname.endsWith(FILE_A) ? meta() : json({}, 404);
      },
    });
    await expect(source.getFile(FILE_A)).resolves.toBeDefined();
    for (const [status, expected] of [
      [404, "NOT_FOUND"],
      [403, "PERMISSION_DENIED"],
    ] as const) {
      media = () => json({}, status);
      await expect(source.openFile(FILE_A)).rejects.toMatchObject(code(expected));
    }
    meta = () => json(item({ parents: ["synthetic-elsewhere-00"] }));
    await expect(source.openFile(FILE_A)).rejects.toMatchObject(code("OUTSIDE_FOLDER"));
    meta = () => json({}, 404);
    await expect(source.openFile(FILE_A)).rejects.toMatchObject(code("NOT_FOUND"));
  });

  it("전송 중 연결이 끊기면 UNAVAILABLE이다", async () => {
    const broken = () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.error(new Error("reset"));
          },
        }),
      );
    const opened = await drive(item(), broken).source.openFile(FILE_A);
    await expect(new Response(opened.stream).text()).rejects.toMatchObject(code("UNAVAILABLE"));
  });

  it("403 본문을 읽다가 시간이 초과되면 권한 거부가 아니라 TIMEOUT이다", async () => {
    const source = createGoogleDriveSource({
      tokens,
      rootFolderId: ROOT,
      timeoutMs: 5,
      maxAttempts: 1,
      transport: async (_url, init) =>
        new Response(
          new ReadableStream({
            start(controller) {
              init.signal!.addEventListener("abort", () => controller.error(new Error("aborted")));
            },
          }),
          { status: 403 },
        ),
    });
    await expect(source.getFile(FILE_A)).rejects.toMatchObject(code("TIMEOUT"));
  });

  it("읽지 않는 동안의 중단과 전체 시간 초과도 원본을 취소한다", async () => {
    const cancel = vi.fn();
    const stalled = () => new Response(new ReadableStream({ cancel }));
    const controller = new AbortController();
    const aborted = await drive(item(), stalled).source.openFile(FILE_A, {
      signal: controller.signal,
    });
    controller.abort();
    expect(cancel).toHaveBeenCalledTimes(1);
    await expect(aborted.stream.getReader().read()).rejects.toMatchObject(code("ABORTED"));
    const late = await drive(item(), stalled, { maxStreamMs: 5 }).source.openFile(FILE_A);
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledTimes(2));
    await expect(late.stream.getReader().read()).rejects.toMatchObject(code("TIMEOUT"));
    const unused = await drive(item(), stalled).source.openFile(FILE_A);
    await unused.stream.cancel();
    expect(cancel).toHaveBeenCalledTimes(3);
  });

  it("재시도 대기를 중단하고, 다운로드 할당량·401·과대 응답을 구분한다", async () => {
    const controller = new AbortController();
    const limited = createGoogleDriveSource({
      tokens,
      rootFolderId: ROOT,
      transport: async () => json({}, 429, { "retry-after": "10" }),
      sleep: () => {
        controller.abort();
        return new Promise<void>(() => {});
      },
    });
    await expect(limited.getFile(FILE_A, controller.signal)).rejects.toMatchObject(code("ABORTED"));

    const invalidate = vi.fn();
    const run = (response: Response, extra = {}) =>
      createGoogleDriveSource({
        tokens: { ...tokens, invalidate },
        rootFolderId: ROOT,
        transport: async () => response,
        ...extra,
      }).getFile(FILE_A);
    await expect(
      run(json({ error: { errors: [{ reason: "downloadQuotaExceeded" }] } }, 403)),
    ).rejects.toMatchObject(code("RATE_LIMITED"));
    await expect(run(json({}, 401))).rejects.toMatchObject(code("AUTH_FAILED"));
    expect(invalidate).toHaveBeenCalledTimes(1);
    await expect(run(json(item()), { maxJsonBytes: 10 })).rejects.toMatchObject(
      code("LIMIT_EXCEEDED"),
    );
  });

  it("ID 형식 위반은 요청 전에 거부하고 크기·버전 조건을 적용한다", async () => {
    const { source, transport } = drive();
    await expect(source.getFile("../etc?x=1")).rejects.toMatchObject(code("INVALID_FILE_ID"));
    expect(transport).not.toHaveBeenCalled();
    await expect(source.openFile(FILE_A, { maxBytes: 1 })).rejects.toMatchObject(code("TOO_LARGE"));
    await expect(
      source.openFile(FILE_A, { expected: { headRevisionId: "rev-0" } }),
    ).rejects.toMatchObject(code("CHANGED"));
  });

  it("다운로드 redirect를 따라가지 않는다", async () => {
    const { source } = drive(
      item(),
      () => new Response(null, { status: 302, headers: { location: "http://169.254.169.254/" } }),
    );
    await expect(source.openFile(FILE_A)).rejects.toMatchObject(code("REDIRECT_BLOCKED"));
  });

  it.each(["short", `${content}-longer`, "x".repeat(content.length)])(
    "크기나 해시가 다르면 스트림이 실패한다",
    async (body) => {
      const { source } = drive(item(), () => new Response(body));
      const opened = await source.openFile(FILE_A);
      await expect(new Response(opened.stream).text()).rejects.toMatchObject(code("CHANGED"));
    },
  );

  it("멈춘 본문은 timeout, 호출자 중단은 ABORTED로 원본을 취소한다", async () => {
    const cancel = vi.fn();
    const stalled = () => new Response(new ReadableStream({ cancel }));
    const slow = await drive(item(), stalled, { idleTimeoutMs: 5 }).source.openFile(FILE_A);
    await expect(slow.stream.getReader().read()).rejects.toMatchObject(code("TIMEOUT"));
    const controller = new AbortController();
    const opened = await drive(item(), stalled).source.openFile(FILE_A, {
      signal: controller.signal,
    });
    const pending = opened.stream.getReader().read();
    controller.abort();
    await expect(pending).rejects.toMatchObject(code("ABORTED"));
    expect(cancel).toHaveBeenCalledTimes(2);
  });

  it("목록은 하위 폴더와 pageToken을 따라가고 바로가기를 제외한다", async () => {
    const transport = vi.fn<Transport>(async (url) => {
      const query = new URL(url).searchParams;
      if (query.get("q")!.startsWith(`'${ROOT}'`))
        return query.get("pageToken")
          ? json({ files: [folder] })
          : json({
              nextPageToken: "p2",
              files: [
                item({ id: FILE_B, parents: [ROOT] }),
                item({ mimeType: "application/vnd.google-apps.shortcut" }),
              ],
            });
      return json({ files: [item()] });
    });
    const source = createGoogleDriveSource({ tokens, transport, rootFolderId: ROOT });
    const listing = await source.listFiles();
    expect(listing.files.map((file) => file.fileId)).toEqual([FILE_B, FILE_A]);
    expect(listing.skipped).toEqual({ shortcut: 1, unsupported: 0 });
  });

  it.each([
    ["AUTH_FAILED", 401, {}, 1],
    ["PERMISSION_DENIED", 403, {}, 1],
    ["NOT_FOUND", 404, {}, 1],
    ["RATE_LIMITED", 403, { error: { errors: [{ reason: "userRateLimitExceeded" }] } }, 3],
    ["RATE_LIMITED", 429, {}, 3],
    ["UNAVAILABLE", 503, {}, 3],
  ])("%s(%i): 정해진 횟수만 시도하고 원문을 노출하지 않는다", async (expected, status, body, n) => {
    const transport = vi.fn<Transport>(async () => json(body, status));
    const source = createGoogleDriveSource({
      tokens,
      transport,
      sleep: noSleep,
      rootFolderId: ROOT,
    });
    await expect(source.getFile(FILE_A)).rejects.toMatchObject({
      code: expected,
      message: `ARCHIVE_${expected}`,
    });
    expect(transport).toHaveBeenCalledTimes(n);
  });

  it("Retry-After를 따르고 이후 성공하며, 응답이 없으면 TIMEOUT이다", async () => {
    const sleep = vi.fn(noSleep);
    let calls = 0;
    const source = createGoogleDriveSource({
      tokens,
      sleep,
      rootFolderId: ROOT,
      transport: async () =>
        ++calls === 1 ? json({}, 429, { "retry-after": "2" }) : json(item({ parents: [ROOT] })),
    });
    await expect(source.getFile(FILE_A)).resolves.toMatchObject({ fileId: FILE_A });
    expect(sleep).toHaveBeenCalledWith(2000);
    const hang: Transport = (_url, init) =>
      new Promise((_resolve, reject) =>
        init.signal!.addEventListener("abort", () => reject(new Error("aborted"))),
      );
    const slow = createGoogleDriveSource({
      tokens,
      transport: hang,
      timeoutMs: 5,
      maxAttempts: 1,
      rootFolderId: ROOT,
    });
    await expect(slow.getFile(FILE_A)).rejects.toMatchObject(code("TIMEOUT"));
  });
});

describe("Sheets 읽기 전용 공급자", () => {
  const header = { values: Object.values(ARCHIVE_COLUMNS).map((v) => ({ formattedValue: v })) };
  const values: Record<string, unknown> = {
    cohort: { formattedValue: "19" },
    classDate: { formattedValue: "3. 8", effectiveValue: { numberValue: 45724 } },
    submitter: {
      formattedValue: "가상학생",
      note: "가상학생",
      chipRuns: [{ chip: { personProperties: { email: "s@example.invalid" } } }],
    },
    fileLink: {
      formattedValue: "@",
      chipRuns: [{ chip: { richLinkProperties: { uri: driveUrl(FILE_A) } } }],
    },
  };
  const data = { values: Object.keys(ARCHIVE_COLUMNS).map((key) => values[key] ?? {}) };
  const sheets = (rowData: unknown[]) => json({ sheets: [{ data: [{ rowData }] }] });
  const props = json.bind(null, {
    sheets: [{ properties: { title: "목록", gridProperties: { rowCount: 4, columnCount: 14 } } }],
  });
  const source = (transport: Transport) =>
    createGoogleSheetsSource({
      tokens,
      transport,
      spreadsheetId: "synthetic-sheet",
      sheetTitle: "목록",
      pageRows: 2,
    });

  it("행 범위를 나눠 읽고 사용자 칩·메모·링크 칩을 보존한다", async () => {
    const transport = vi.fn<Transport>(async (url) => {
      const range = new URL(url).searchParams.get("ranges");
      if (!range) return props();
      return range.endsWith("A1:N2") ? sheets([header, data]) : sheets([data]);
    });
    const rows = await source(transport).readRows();
    expect(rows.map((r) => r.rowNumber)).toEqual([2, 3]);
    expect(transport).toHaveBeenCalledTimes(3);
    expect(new URL(transport.mock.calls[1][0]).searchParams.get("fields")).toContain("chipRuns");
    expect(normalizeArchiveRows(rows)[0]).toMatchObject({
      classDate: "2025-03-08",
      driveFileId: FILE_A,
      submitters: [{ email: "s@example.invalid", label: "가상학생" }],
    });
  });

  it("머리글이 다르면 SCHEMA_MISMATCH, 중간 페이지 실패는 부분 결과 없이 실패한다", async () => {
    await expect(
      source(async (url) =>
        url.includes("ranges") ? sheets([{ values: [] }]) : props(),
      ).readRows(),
    ).rejects.toMatchObject(code("SCHEMA_MISMATCH"));
    await expect(
      source(async (url) => {
        const range = new URL(url).searchParams.get("ranges");
        if (!range) return props();
        return range.endsWith("A1:N2") ? sheets([header, data]) : json({}, 404);
      }).readRows(),
    ).rejects.toMatchObject(code("NOT_FOUND"));
  });
});

describe("서비스 계정 토큰", () => {
  const privateKey = generateKeyPairSync("rsa", { modulusLength: 2048 })
    .privateKey.export({ type: "pkcs8", format: "pem" })
    .toString();
  const credentials = { clientEmail: "reader@example.invalid", privateKey };

  it("읽기 전용 scope로 서명해 요청하고 만료 전까지 재사용한다", async () => {
    const transport = vi.fn<Transport>(async () =>
      json({ access_token: "synthetic-access", expires_in: 3600 }),
    );
    const provider = createServiceAccountTokenProvider(credentials, { transport });
    expect(await provider.getAccessToken()).toBe("synthetic-access");
    await provider.getAccessToken();
    expect(transport).toHaveBeenCalledTimes(1);
    const assertion = new URLSearchParams(String(transport.mock.calls[0][1].body)).get(
      "assertion",
    )!;
    const claims = JSON.parse(Buffer.from(assertion.split(".")[1], "base64url").toString());
    expect(claims).toMatchObject({ scope: ARCHIVE_GOOGLE_SCOPE, iss: credentials.clientEmail });
    expect(transport.mock.calls[0][1].headers).not.toHaveProperty("Authorization");
  });

  it("폐기한 토큰은 다음 요청에서 다시 발급한다", async () => {
    const transport = vi.fn<Transport>(async () =>
      json({ access_token: "synthetic-access", expires_in: 3600 }),
    );
    const provider = createServiceAccountTokenProvider(credentials, { transport });
    await provider.getAccessToken();
    provider.invalidate!();
    await provider.getAccessToken();
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it("거부된 키는 AUTH_FAILED이다", async () => {
    const provider = createServiceAccountTokenProvider(credentials, {
      transport: async () => json({ error: "invalid_grant" }, 400),
    });
    await expect(provider.getAccessToken()).rejects.toMatchObject(code("AUTH_FAILED"));
  });
});
