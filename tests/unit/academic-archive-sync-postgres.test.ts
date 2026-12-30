// @vitest-environment node
/**
 * #164 아카이브 동기화·연결·인가의 실제 PostgreSQL 회귀입니다.
 * 소유 임시 클러스터(HRA_TEST_PG_BIN)에 최소 기본 표, G1 학적·#165 운영 인력·#161 교수 검토 SQL, 아카이브 SQL을 설치합니다.
 * 원본은 가짜 공급자의 합성 데이터이며 실제 Google·운영 DB에 접속하지 않습니다.
 */
import { neon, neonConfig } from "@neondatabase/serverless";
import { drizzle, type NeonHttpDatabase } from "drizzle-orm/neon-http";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/lib/db/schema";
import { createQaPostgres } from "../support/resource-qa-postgres.mjs";
import {
  createPsqlTransport,
  qaDatabaseUrl,
  qaNeonEndpoint,
} from "../support/neon-psql-transport.mjs";
import { driveUrl, FILE_A, FILE_B, row } from "../fixtures/academic-archive";

const mocks = vi.hoisted(() => ({
  database: undefined as NeonHttpDatabase<typeof schema> | undefined,
  session: null as { user: { id: string; role: string } } | null,
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/request-session", () => ({ getRequestSession: async () => mocks.session }));
vi.mock("@/lib/auth", () => ({ auth: async () => mocks.session }));
vi.mock("@/lib/api-v1-principal", () => ({ freshMobilePrincipalIdentity: async () => undefined }));
vi.mock("@/lib/db", () => ({
  get db() {
    if (!mocks.database) throw new Error("격리 DB 준비 전 호출");
    return mocks.database;
  },
}));

import {
  applyArchiveSync,
  authorizeArchiveDownload,
  confirmArchiveUnit,
  getArchiveItem,
  linkArchiveItem,
  getArchiveFilterOptions,
  listArchiveItems,
  previewArchiveSync,
  setArchiveFacultyGrant,
  unlinkArchiveItem,
} from "@/features/academics/archive/application-service";
import { downloadArchiveFile, portalAccess } from "@/features/academics/archive/download-service";
import { listPortalArchive } from "@/features/academics/archive/portal-service";
import { ArchiveError, type ArchiveErrorCode } from "@/features/academics/archive/contracts";
import { createFakeArchiveProvider } from "@/features/academics/archive/fake-provider";

const bin = process.env.HRA_TEST_PG_BIN;
const source = (name: string) =>
  readFileSync(new URL(`../../scripts/${name}`, import.meta.url), "utf8");

const ids = {
  approver: "16400000-0000-4000-8000-000000000001",
  admin: "16400000-0000-4000-8000-000000000002",
  faculty: "16400000-0000-4000-8000-000000000003",
  pending: "16400000-0000-4000-8000-000000000004",
  student: "16400000-0000-4000-8000-000000000005",
  studentTwo: "16400000-0000-4000-8000-000000000006",
  studentOther: "16400000-0000-4000-8000-000000000007",
  facultyTwo: "16400000-0000-4000-8000-000000000008",
};
const professor = "16400000-0000-4000-8000-0000000000f1";
const cohort18 = "16400000-0000-4000-8000-0000000000c8";
const cohort19 = "16400000-0000-4000-8000-0000000000c9";
const enrollment = {
  one: "16400000-0000-4000-8000-0000000000e1",
  two: "16400000-0000-4000-8000-0000000000e2",
  other: "16400000-0000-4000-8000-0000000000e3",
};
const FILE_C = "synthetic-file-cccc";

const second = () =>
  row(
    {
      assignmentTitle: "합성 조별 과제",
      group: "1조",
      versionStatus: "이전",
      fileLink: { text: "열기", links: [driveUrl(FILE_B)] },
    },
    3,
  );
const world = () => {
  const provider = createFakeArchiveProvider({
    rows: [row(), second()],
    files: {
      [FILE_A]: { name: "synthetic.pdf", content: "a" },
      [FILE_B]: { name: "synthetic.pdf", content: "b" },
    },
  });
  return { provider, synthetic: true, scope: "a".repeat(64) };
};

describe.skipIf(!bin)("#164 과거 과제 아카이브(격리 PostgreSQL)", () => {
  let cluster: ReturnType<typeof createQaPostgres>;
  const previousFetch = neonConfig.fetchFunction;
  const previousEndpoint = neonConfig.fetchEndpoint;

  const run = (statement: string) =>
    spawnSync(join(bin!, "psql"), ["-X", "-q", "-At", "-v", "ON_ERROR_STOP=1"], {
      input: statement,
      encoding: "utf8",
      env: { LC_ALL: "C", NODE_ENV: "test", ...cluster.environment },
      timeout: 30_000,
    });
  const value = (statement: string) => {
    const result = run(statement);
    if (result.status !== 0) throw new Error(`예상하지 못한 SQL 실패 ${result.stderr}`);
    return result.stdout.trim();
  };
  const counts = () =>
    value(`SELECT (SELECT count(*) FROM academic_archive_items) || '/' ||
      (SELECT count(*) FROM academic_archive_links) || '/' ||
      (SELECT count(*) FROM academic_archive_access_log);`);
  const login = (who: keyof typeof ids | null, role = "MEMBER") => {
    mocks.session = who ? { user: { id: ids[who], role } } : null;
  };
  const sync = async (archive: ReturnType<typeof world>) => {
    const preview = await previewArchiveSync(archive);
    return { preview, result: await applyArchiveSync({ planHash: preview.planHash }, archive) };
  };
  const at = (id: string) => ({
    itemId: id,
    expectedVersion: Number(
      value(`SELECT row_version FROM academic_archive_items WHERE id='${id}';`),
    ),
  });
  const itemId = (title: string) =>
    value(`SELECT id FROM academic_archive_items WHERE assignment_title='${title}';`);

  beforeAll(() => {
    cluster = createQaPostgres(bin!);
    value(`CREATE TYPE user_role AS ENUM ('ADMIN','FACULTY','MEMBER','PENDING');
      CREATE TABLE users(id uuid PRIMARY KEY, role user_role NOT NULL);
      CREATE TABLE cohorts(id uuid PRIMARY KEY, name varchar(100) NOT NULL);
      CREATE TABLE faculty(id uuid PRIMARY KEY, name text NOT NULL);`);
    value(source("migrate-academic-students.sql"));
    value(source("migrate-academic-archive.sql"));
    value(`INSERT INTO users VALUES ('${ids.approver}','MEMBER'),('${ids.admin}','ADMIN'),
        ('${ids.faculty}','FACULTY'),('${ids.pending}','PENDING'),('${ids.student}','MEMBER');
      INSERT INTO cohorts VALUES ('${cohort18}','18기'),('${cohort19}','19기');
      INSERT INTO academic_students(id,display_name) VALUES
        ('${enrollment.one}','합성 학생1'),('${enrollment.two}','합성 학생2'),('${enrollment.other}','합성 학생3');
      INSERT INTO cohort_enrollments(id,student_id,cohort_id) VALUES
        ('${enrollment.one}','${enrollment.one}','${cohort18}'),
        ('${enrollment.two}','${enrollment.two}','${cohort18}'),
        ('${enrollment.other}','${enrollment.other}','${cohort19}');
      INSERT INTO users VALUES ('${ids.studentTwo}','MEMBER'),('${ids.studentOther}','MEMBER');
      UPDATE academic_students SET user_id='${ids.student}' WHERE id='${enrollment.one}';
      UPDATE academic_students SET user_id='${ids.studentTwo}' WHERE id='${enrollment.two}';
      UPDATE academic_students SET user_id='${ids.studentOther}' WHERE id='${enrollment.other}';
      INSERT INTO faculty VALUES ('${professor}','합성 교수');`);
    const transport = createPsqlTransport(cluster.environment);
    neonConfig.fetchEndpoint = qaNeonEndpoint;
    neonConfig.fetchFunction = async (address: unknown, options: RequestInit) => {
      if (String(address) !== qaNeonEndpoint) throw new Error("격리 SQL 범위 이외 요청 차단");
      try {
        return Response.json(await transport(JSON.parse(String(options.body))));
      } catch (error) {
        const { message, code } = error as { message?: string; code?: string };
        return Response.json({ message, code }, { status: 400 });
      }
    };
    mocks.database = drizzle(neon(qaDatabaseUrl), { schema });
  }, 60_000);

  afterAll(() => {
    neonConfig.fetchFunction = previousFetch;
    neonConfig.fetchEndpoint = previousEndpoint;
    cluster?.close();
  });

  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.stubEnv("ACADEMIC_ENABLED", "true");
    vi.stubEnv("ACADEMIC_ARCHIVE_ENABLED", "true");
    vi.stubEnv("ACADEMIC_APPROVER_USER_ID", ids.approver);
    login("approver");
    value(`ALTER TABLE academic_archive_items DISABLE TRIGGER USER;
      ALTER TABLE academic_archive_links DISABLE TRIGGER USER;
      ALTER TABLE academic_archive_faculty_grants DISABLE TRIGGER USER;
      ALTER TABLE academic_archive_access_log DISABLE TRIGGER USER;
      TRUNCATE academic_archive_items, academic_archive_links, academic_archive_faculty_grants, academic_archive_access_log;
      ALTER TABLE academic_archive_items ENABLE TRIGGER USER;
      ALTER TABLE academic_archive_links ENABLE TRIGGER USER;
      ALTER TABLE academic_archive_faculty_grants ENABLE TRIGGER USER;
      ALTER TABLE academic_archive_access_log ENABLE TRIGGER USER;`);
  });

  it("SQL은 재적용할 수 있고 다른 구조는 수용하지 않는다", () => {
    value(source("migrate-academic-archive.sql"));
    value("ALTER TABLE academic_archive_links ADD COLUMN drift text;");
    expect(run(source("migrate-academic-archive.sql")).stderr).toContain(
      "archive_migration_column_mismatch",
    );
    value("ALTER TABLE academic_archive_links DROP COLUMN drift;");
  });

  it("dry-run은 쓰기가 없고, 첫 반영 뒤 반복·정렬 변경은 중복을 만들지 않는다", async () => {
    const archive = world();
    const preview = await previewArchiveSync(archive);
    expect(counts()).toBe("0/0/0");
    expect(preview.writes).toEqual({ inserts: 2, updates: 0 });
    expect(preview.summary).toMatchObject({ NEW: 2, UNLINKED: 2, PREVIOUS_VERSION: 1 });
    await expect(applyArchiveSync({ planHash: preview.planHash }, archive)).resolves.toEqual({
      inserted: 2,
      updated: 0,
    });
    expect(counts()).toBe("2/0/3");

    archive.provider.rows.reverse();
    archive.provider.rows.forEach((item, index) => (item.rowNumber = index + 2));
    const again = await sync(archive);
    expect(again.result).toEqual({ inserted: 0, updated: 0 });
    expect(again.preview.summary).toMatchObject({ NEW: 0, CHANGED: 0, SOURCE_MISSING: 0 });
    expect(counts().split("/")[0]).toBe("2");
  });

  it("완전 중복 행은 한 항목이며 내용이 다른 키 충돌은 쓰지 않는다", async () => {
    const archive = world();
    archive.provider.rows.push(row({}, 9), { ...second(), rowNumber: 10 });
    archive.provider.rows[3].cells.note = { ...archive.provider.rows[3].cells.note, text: "다름" };
    const { preview, result } = await sync(archive);
    expect(result.inserted).toBe(1);
    expect(preview.summary.DUPLICATE).toBe(2);
    expect(preview.summary.REVIEW_REQUIRED).toBeGreaterThan(0);
  });

  it("파일 링크가 여럿인 행은 원본 가용성과 무관하게 검토 대상이다", async () => {
    const archive = world();
    archive.provider.rows[0] = row({
      fileLink: { text: "열기", links: [driveUrl(FILE_A), driveUrl(FILE_B)] },
    });
    const preview = await previewArchiveSync(archive);
    const entry = preview.entries.find((item) => item.issues.includes("MULTIPLE_FILE_LINKS"))!;
    expect(entry.categories).toContain("REVIEW_REQUIRED");
  });

  it("버전 변경·권한 철회·원본 누락·파일 연결을 이력 삭제 없이 반영한다", async () => {
    const archive = world();
    archive.provider.rows.push(row({ assignmentTitle: "파일 없는 과제", fileLink: "" }, 4));
    await sync(archive);
    const id = itemId("합성 과제");
    await linkArchiveItem({ ...at(id), enrollmentId: enrollment.one });

    archive.provider.files.set(FILE_A, { name: "synthetic.pdf", content: "a2", revision: "2" });
    archive.provider.files.get(FILE_B)!.revoked = true;
    archive.provider.files.set(FILE_C, { name: "synthetic.pdf", content: "c" });
    archive.provider.rows[2].cells.fileLink = {
      ...archive.provider.rows[2].cells.fileLink,
      links: [driveUrl(FILE_C)],
    };
    const changed = await sync(archive);
    expect(changed.result).toEqual({ inserted: 0, updated: 3 });
    expect(changed.preview.summary).toMatchObject({ CHANGED: 3, ACCESS_REVOKED: 1 });
    await expect(getArchiveItem(id)).resolves.toMatchObject({ linkStatus: "RECHECK" });
    await expect(authorizeArchiveDownload(itemId("합성 조별 과제"))).rejects.toMatchObject({
      code: "NOT_DOWNLOADABLE",
    });
    // 접근을 잃어도 마지막 확인 해시는 남습니다.
    expect(value("SELECT count(*) FROM academic_archive_items WHERE md5 IS NOT NULL;")).toBe("3");

    archive.provider.rows.splice(0, 1);
    const removed = await sync(archive);
    expect(removed.preview.summary.SOURCE_MISSING).toBe(1);
    expect(counts().split("/").slice(0, 2)).toEqual(["3", "1"]);
    expect(run("DELETE FROM academic_archive_items;").stderr).toContain(
      "archive_history_immutable",
    );
    expect(run("UPDATE academic_archive_access_log SET result='X';").status).not.toBe(0);
  });

  it("중간 실패는 전체를 되돌리고 제약이 중복 키를 거부한다", async () => {
    // 첫 INSERT 뒤 두 번째에서 실패시켜 앞선 항목·감사까지 취소되는지 확인합니다.
    value(`CREATE FUNCTION fail_second_insert() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN IF (SELECT count(*) FROM academic_archive_items) > 0 THEN RAISE EXCEPTION 'synthetic'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER fail_second BEFORE INSERT ON academic_archive_items
        FOR EACH ROW EXECUTE FUNCTION fail_second_insert();`);
    try {
      await expect(sync(world())).rejects.toMatchObject({ code: "FAILED" });
      expect(counts()).toBe("0/0/0");
    } finally {
      value(`DROP TRIGGER fail_second ON academic_archive_items;
        DROP FUNCTION fail_second_insert();`);
    }
    await sync(world());
    const copy = run(`INSERT INTO academic_archive_items SELECT (jsonb_populate_record(i,
      jsonb_build_object('id', gen_random_uuid()))).* FROM academic_archive_items i LIMIT 1;`);
    expect(copy.stderr).toContain("academic_archive_items_source_unique");
  });

  it("검토한 계획과 달라지면 거부하고 합성이 아니면 승인 해시 없이는 반영하지 않는다", async () => {
    const archive = world();
    const preview = await previewArchiveSync(archive);
    const real = { ...archive, synthetic: false };
    const planHash = preview.planHash;
    await expect(applyArchiveSync({ planHash }, real)).rejects.toMatchObject({
      code: "APPLY_NOT_ALLOWED",
    });
    vi.stubEnv("VERCEL_ENV", "production");
    await expect(applyArchiveSync({ planHash }, archive)).rejects.toMatchObject({
      code: "APPLY_NOT_ALLOWED",
    });
    vi.stubEnv("ACADEMIC_ARCHIVE_APPROVED_PLAN_HASH", planHash);
    await expect(applyArchiveSync({ planHash }, real)).rejects.toMatchObject({
      code: "APPLY_NOT_ALLOWED",
    });
    vi.stubEnv("ACADEMIC_ARCHIVE_APPLY_ENABLED", "true");
    archive.provider.files.get(FILE_A)!.revision = "9";
    await expect(applyArchiveSync({ planHash }, real)).rejects.toMatchObject({
      code: "PLAN_STALE",
    });
    expect(counts()).toBe("0/0/0");
    archive.provider.files.get(FILE_A)!.revision = undefined;
    await expect(applyArchiveSync({ planHash }, real)).resolves.toMatchObject({ inserted: 2 });
  });

  it("연결은 같은 기수의 학적만 수동으로 하며 개인 항목은 한 명이다", async () => {
    await sync(world());
    const personal = itemId("합성 과제");
    const group = itemId("합성 조별 과제");
    await expect(
      linkArchiveItem({ ...at(personal), enrollmentId: enrollment.other }),
    ).rejects.toMatchObject({ code: "COHORT_MISMATCH" });
    await linkArchiveItem({ ...at(personal), enrollmentId: enrollment.one });
    await linkArchiveItem({ ...at(personal), enrollmentId: enrollment.one });
    await expect(
      linkArchiveItem({ ...at(personal), enrollmentId: enrollment.two }),
    ).rejects.toMatchObject({ code: "INDIVIDUAL_CONFLICT" });
    await linkArchiveItem({ ...at(group), enrollmentId: enrollment.one });
    await linkArchiveItem({ ...at(group), enrollmentId: enrollment.two });
    await expect(confirmArchiveUnit({ ...at(group), unit: "INDIVIDUAL" })).rejects.toMatchObject({
      code: "INDIVIDUAL_CONFLICT",
    });
    await confirmArchiveUnit({ ...at(group), unit: "GROUP" });
    await unlinkArchiveItem({ ...at(personal), enrollmentId: enrollment.one });
    const detail = await getArchiveItem(personal);
    expect(detail).toMatchObject({ linkStatus: "UNLINKED", links: [] });
    expect(JSON.stringify(detail)).not.toContain(FILE_A);
    await expect(listArchiveItems({ linkStatus: "LINKED" })).resolves.toMatchObject([
      { id: group, unitConfirmed: true },
    ]);
    const grant = await authorizeArchiveDownload(personal);
    expect(grant.driveFileId).toBe(FILE_A);
  });

  it("본 뒤에 바뀐 항목은 거부하고, 내용이 바뀌면 연결마다 다시 확인해야 LINKED가 된다", async () => {
    const archive = world();
    await sync(archive);
    const group = itemId("합성 조별 과제");
    const seen = at(group);
    await linkArchiveItem({ ...seen, enrollmentId: enrollment.one });
    await expect(linkArchiveItem({ ...seen, enrollmentId: enrollment.two })).rejects.toMatchObject({
      code: "ITEM_STALE",
    });
    await expect(
      unlinkArchiveItem({ ...seen, enrollmentId: enrollment.one }),
    ).rejects.toMatchObject({ code: "ITEM_STALE" });
    await expect(confirmArchiveUnit({ ...seen, unit: "GROUP" })).rejects.toMatchObject({
      code: "ITEM_STALE",
    });
    await linkArchiveItem({ ...at(group), enrollmentId: enrollment.two });

    archive.provider.files.set(FILE_B, { name: "synthetic.pdf", content: "b2", revision: "2" });
    await sync(archive);
    await linkArchiveItem({ ...at(group), enrollmentId: enrollment.one });
    const partly = await getArchiveItem(group);
    expect(partly.linkStatus).toBe("RECHECK");
    expect(partly.links.map((link) => link.needsRecheck).sort()).toEqual([false, true]);
    await linkArchiveItem({ ...at(group), enrollmentId: enrollment.two });
    await expect(getArchiveItem(group)).resolves.toMatchObject({ linkStatus: "LINKED" });

    // 다시 바뀌면 모두 재확인이며, 확인하지 않은 연결을 해제하면 남은 상태로 다시 계산합니다.
    archive.provider.files.set(FILE_B, { name: "synthetic.pdf", content: "b3", revision: "3" });
    await sync(archive);
    await linkArchiveItem({ ...at(group), enrollmentId: enrollment.one });
    await unlinkArchiveItem({ ...at(group), enrollmentId: enrollment.two });
    await expect(getArchiveItem(group)).resolves.toMatchObject({ linkStatus: "LINKED" });
  });

  it("지정 승인자만 허용하고 플래그가 꺼지면 거부한다", async () => {
    for (const [who, role, code] of [
      [null, "", "FORBIDDEN"],
      ["admin", "ADMIN", "FORBIDDEN"],
      ["faculty", "FACULTY", "FORBIDDEN"],
      ["pending", "PENDING", "FORBIDDEN"],
    ] as const) {
      login(who, role);
      await expect(previewArchiveSync(world())).rejects.toMatchObject({ code });
      await expect(listArchiveItems()).rejects.toMatchObject({ code });
    }
    // 세션은 남아 있어도 DB에서 승인이 철회된 계정은 반영하지 못합니다.
    login("approver");
    const archive = world();
    const { planHash } = await previewArchiveSync(archive);
    value(`UPDATE users SET role='PENDING' WHERE id='${ids.approver}';`);
    await expect(applyArchiveSync({ planHash }, archive)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    value(`UPDATE users SET role='MEMBER' WHERE id='${ids.approver}';`);
    vi.stubEnv("ACADEMIC_ARCHIVE_ENABLED", "false");
    await expect(listArchiveItems()).rejects.toMatchObject({ code: "DISABLED" });
    expect(counts()).toBe("0/0/0");
  });

  const fetchFile = (id: string, archive = world(), signal?: AbortSignal) =>
    downloadArchiveFile(Promise.resolve({ id }), signal, archive);
  const audits = () =>
    value(`SELECT coalesce(string_agg(result, ',' ORDER BY result), '')
      FROM academic_archive_access_log WHERE action='DOWNLOAD';`);
  /** openFile만 고정 오류로 바꾼 원본 */
  const broken = (code: ArchiveErrorCode) => {
    const archive = world();
    archive.provider.openFile = async () => {
      throw new ArchiveError(code);
    };
    return archive;
  };

  it("다운로드는 지정 승인자에게만 첨부로 전달하고 원본 식별자를 노출하지 않는다", async () => {
    const archive = world();
    archive.provider.rows[0] = row({ fileName: "합성 보고서.pdf" });
    await sync(archive);
    const id = itemId("합성 과제");

    for (const [who, role, status] of [
      [null, "", 401],
      ["pending", "PENDING", 403],
      ["admin", "ADMIN", 403],
      ["faculty", "FACULTY", 403],
      ["student", "MEMBER", 403],
      // 지정 계정이라도 세션의 승인이 철회되면 거부합니다.
      ["approver", "PENDING", 403],
    ] as const) {
      login(who, role);
      const denied = await fetchFile(id, archive);
      expect([who, denied.status]).toEqual([who, status]);
      expect(denied.headers.get("cache-control")).toBe("private, no-store");
      // 없는 식별자도 같은 응답이라 존재 여부가 드러나지 않습니다.
      expect((await fetchFile("not-a-uuid", archive)).status).toBe(status);
    }
    expect(audits()).toBe("");

    // 세션은 남아 있어도 DB에서 철회된 계정에는 원본을 열지 않습니다.
    login("approver");
    value(`UPDATE users SET role='PENDING' WHERE id='${ids.approver}';`);
    expect((await fetchFile(id, archive)).status).toBe(403);
    value(`UPDATE users SET role='MEMBER' WHERE id='${ids.approver}';`);

    const response = await fetchFile(id, archive);
    expect(response.status).toBe(200);
    expect(Object.fromEntries(response.headers)).toMatchObject({
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      "content-type": "application/octet-stream",
      "content-length": "1",
    });
    expect(response.headers.get("content-disposition")).toContain(
      `attachment; filename="__ ___.pdf"; filename*=UTF-8''${encodeURIComponent("합성 보고서.pdf")}`,
    );
    expect(JSON.stringify([...response.headers])).not.toContain(FILE_A);
    expect(await response.text()).toBe("a");
    expect(audits()).toBe("AUTHORIZED");

    expect((await fetchFile("16400000-0000-4000-8000-0000000000ff", archive)).status).toBe(404);
    expect((await fetchFile("../etc", archive)).status).toBe(404);
    vi.stubEnv("ACADEMIC_ARCHIVE_ENABLED", "false");
    for (const who of ["approver", null] as const) {
      login(who);
      expect((await fetchFile(id, archive)).status).toBe(404);
    }
  });

  it("다운로드의 공급자 오류·크기 제한·중단은 고정 응답과 감사로 끝난다", async () => {
    const archive = world();
    await sync(archive);
    const id = itemId("합성 과제");
    for (const [code, status] of [
      ["CHANGED", 409],
      ["PERMISSION_DENIED", 409],
      ["NOT_FOUND", 409],
      ["OUTSIDE_FOLDER", 409],
      ["TOO_LARGE", 413],
      ["RATE_LIMITED", 429],
      ["TIMEOUT", 503],
      ["REDIRECT_BLOCKED", 503],
    ] as const) {
      const response = await fetchFile(id, broken(code));
      expect([code, response.status]).toEqual([code, status]);
      expect(await response.text()).not.toMatch(/synthetic|ARCHIVE_|http/);
    }
    expect(
      audits()
        .split(",")
        .filter((result) => result === "FAILED"),
    ).toHaveLength(8);

    // 승인 뒤 원본 버전이 바뀌면 전달하지 않습니다.
    archive.provider.files.set(FILE_A, { name: "synthetic.pdf", content: "a2", revision: "2" });
    expect((await fetchFile(id, archive)).status).toBe(409);

    // 저장된 크기가 상한을 넘으면 공급자를 부르지 않습니다.
    value(
      `UPDATE academic_archive_items SET size_bytes=${200 * 1024 * 1024 + 1} WHERE id='${id}';`,
    );
    expect((await fetchFile(id, broken("UNAVAILABLE"))).status).toBe(413);
    value(`UPDATE academic_archive_items SET size_bytes=1 WHERE id='${id}';`);

    // 전송 도중 오류는 원문 없이 끊고 감사에 남깁니다.
    const failing = world();
    const open = failing.provider.openFile;
    failing.provider.openFile = async (...args) => ({
      ...(await open(...args)),
      stream: new ReadableStream({
        pull(controller) {
          controller.error(new Error(`provider ${FILE_A}`));
        },
      }),
    });
    const before = audits().split(",").length;
    const response = await fetchFile(id, failing);
    await expect(response.text()).rejects.toThrow("파일 전송이 중단되었습니다.");
    expect(audits().split(",")).toHaveLength(before + 2);

    // 호출자의 중단 신호는 공급자에게 전달합니다.
    const signal = new AbortController().signal;
    const spy = vi.fn(open);
    failing.provider.openFile = spy;
    await (await fetchFile(id, failing, signal)).body?.cancel();
    expect(spy.mock.calls[0][1]).toMatchObject({ signal, maxBytes: 200 * 1024 * 1024 });

    // 설정이 없으면 외부 접속 없이 거부합니다.
    expect((await downloadArchiveFile(Promise.resolve({ id }))).status).toBe(503);
  });

  it("목록 조건·학생별 이력·버전 묶음은 저장된 값과 직접 연결만 따른다", async () => {
    const archive = world();
    archive.provider.files.set(FILE_C, { name: "synthetic.pdf", content: "c" });
    archive.provider.rows.push(
      row(
        {
          versionStatus: "이전",
          submittedAt: "2025-03-09",
          fileName: "초안.pdf",
          fileLink: { text: "열기", links: [driveUrl(FILE_C)] },
        },
        4,
      ),
    );
    await sync(archive);
    const titles = async (filter: Parameters<typeof listArchiveItems>[0]) =>
      (await listArchiveItems(filter)).map((item) => item.assignmentTitle).sort();
    await expect(titles({ cohort: 18, classDate: "2025-03-08" })).resolves.toHaveLength(3);
    await expect(titles({ classDate: "2025-03-09" })).resolves.toEqual([]);
    await expect(titles({ field: "고전", title: "조별" })).resolves.toEqual(["합성 조별 과제"]);
    await expect(titles({ field: "없는 분야" })).resolves.toEqual([]);
    await expect(titles({ title: "%" })).resolves.toEqual([]);
    await expect(titles({ versionStatus: "FINAL" })).resolves.toEqual(["합성 과제"]);
    await expect(listArchiveItems({ classDate: "어제" })).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });

    const final = value("SELECT id FROM academic_archive_items WHERE version_status='FINAL';");
    const detail = await getArchiveItem(final);
    expect(detail.versions.map((version) => version.versionStatus)).toEqual(["PREVIOUS"]);
    expect(detail.candidates.map((candidate) => candidate.enrollmentId)).toEqual([
      enrollment.one,
      enrollment.two,
    ]);
    await linkArchiveItem({ ...at(final), enrollmentId: enrollment.two });
    await expect(getArchiveFilterOptions()).resolves.toMatchObject({
      cohorts: [18],
      fields: ["고전"],
      students: [{ id: enrollment.two, displayName: "합성 학생2" }],
    });
    await expect(listArchiveItems({ studentId: enrollment.two })).resolves.toMatchObject([
      { id: final },
    ]);
    await expect(listArchiveItems({ studentId: enrollment.one })).resolves.toEqual([]);

    login("student", "MEMBER");
    await expect(getArchiveFilterOptions()).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("수업일·기수가 비어 있어도 같은 과제의 다른 버전을 묶는다", async () => {
    const archive = world();
    const blank = { cohort: "", classDate: "" };
    archive.provider.rows.splice(
      0,
      2,
      row(blank),
      row(
        {
          ...blank,
          versionStatus: "이전",
          fileLink: { text: "열기", links: [driveUrl(FILE_B)] },
        },
        3,
      ),
    );
    await sync(archive);
    const final = value("SELECT id FROM academic_archive_items WHERE version_status='FINAL';");
    await expect(getArchiveItem(final)).resolves.toMatchObject({
      cohort: null,
      classDate: null,
      versions: [{ versionStatus: "PREVIOUS" }],
    });
  });

  it("원본이 다르면 다른 원본의 항목을 누락·갱신하지 않고 겹치는 출처는 만들지 않는다", async () => {
    await sync(world());
    const snapshot = () =>
      value(`SELECT string_agg(id || ':' || source_status || ':' || row_version, ',' ORDER BY id)
        FROM academic_archive_items;`);
    const before = snapshot();
    // 다른 시트: 겹치는 행 하나와 다른 기수의 새 행 하나
    const next = { ...world(), scope: "b".repeat(64) };
    next.provider.rows.splice(1, 1, row({ cohort: "19기", assignmentTitle: "19기 과제" }, 3));
    const { preview, result } = await sync(next);
    expect(preview.summary).toMatchObject({ SOURCE_MISSING: 0, OTHER_SOURCE: 1, NEW: 1 });
    expect(preview).toMatchObject({
      otherSourceItems: 2,
      cohorts: { covered: [18, 19], unverified: [16, 17, 20] },
    });
    expect(result).toEqual({ inserted: 1, updated: 0 });
    expect(snapshot()).toContain(before.split(",")[0]);
    expect(value("SELECT count(*) FROM academic_archive_items;")).toBe("3");
    // 원래 시트로 돌아오면 두 번째 원본의 항목은 그대로 둡니다.
    const again = await previewArchiveSync(world());
    expect(again).toMatchObject({ writes: { inserts: 0, updates: 0 }, otherSourceItems: 1 });
    expect(again.summary.SOURCE_MISSING).toBe(0);
  });

  it("빈 폴더 목록이나 빈 시트는 삭제·철회로 기록하지 않고 거부한다", async () => {
    const empty = world();
    empty.provider.files.clear();
    await expect(previewArchiveSync(empty)).rejects.toMatchObject({ code: "SOURCE_EMPTY" });
    await sync(world());
    const { planHash } = await previewArchiveSync(world());
    const before = counts();
    const noSheet = world();
    noSheet.provider.rows.splice(0);
    for (const archive of [empty, noSheet]) {
      await expect(previewArchiveSync(archive)).rejects.toMatchObject({ code: "SOURCE_EMPTY" });
      await expect(applyArchiveSync({ planHash }, archive)).rejects.toMatchObject({
        code: "SOURCE_EMPTY",
      });
    }
    expect(counts()).toBe(before);
    expect(
      value(`SELECT count(*) FROM academic_archive_items
        WHERE source_status='PRESENT' AND access_status='ACCESSIBLE';`),
    ).toBe("2");
  });

  it("화면용 계획에는 출처 키·원본 범위·해시·파일 ID·제출자 값이 없다", async () => {
    const archive = world();
    for (const stage of ["new", "stored"] as const) {
      const preview = await previewArchiveSync(archive);
      for (const entry of preview.entries) {
        expect(Object.keys(entry).sort()).toEqual(["categories", "issues", "itemId", "rowNumber"]);
      }
      if (stage === "new") await applyArchiveSync({ planHash: preview.planHash }, archive);
      const secrets =
        value(`SELECT string_agg(concat_ws(',', source_key, source_scope, content_hash,
        md5, sha256, drive_file_id), ',') FROM academic_archive_items;`).split(",");
      const body = JSON.stringify(await previewArchiveSync(archive));
      for (const secret of [...secrets, "가상학생", archive.scope]) {
        expect(body).not.toContain(secret);
      }
      expect(body.match(/[0-9a-f]{32,}/g)).toHaveLength(1); // 계획 식별값 하나
    }
  });

  it("같은 계획의 동시 반영은 한 번만 성공하고 중복이 없다", async () => {
    const archive = world();
    const { planHash } = await previewArchiveSync(archive);
    const results = await Promise.allSettled([
      applyArchiveSync({ planHash }, archive),
      applyArchiveSync({ planHash }, archive),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find((result) => result.status === "rejected")).toMatchObject({
      reason: { code: "PLAN_STALE" },
    });
    expect(counts()).toBe("2/0/3");
  });

  it("다운로드 승인값은 저장한 MD5·SHA-256·revision이다", async () => {
    await sync(world());
    const id = itemId("합성 과제");
    const stored = value(`SELECT md5 || ',' || coalesce(sha256, '') || ',' ||
      coalesce(head_revision_id, '') FROM academic_archive_items WHERE id='${id}';`).split(",");
    const { expected } = await authorizeArchiveDownload(id);
    expect([expected.md5, expected.sha256 ?? "", expected.headRevisionId ?? ""]).toEqual(stored);
  });

  describe("학생·교수 읽기 전용 열람", () => {
    const threeFiles = () => {
      const archive = world();
      archive.provider.rows.splice(
        0,
        2,
        row(),
        row(
          {
            assignmentTitle: "합성 조별 과제",
            group: "1조",
            fileLink: { text: "열기", links: [driveUrl(FILE_B)] },
          },
          3,
        ),
        row(
          {
            assignmentTitle: "합성 초안 과제",
            versionStatus: "이전",
            fileLink: { text: "열기", links: [driveUrl(FILE_C)] },
          },
          4,
        ),
      );
      archive.provider.files.set(FILE_C, { name: "synthetic.pdf", content: "c" });
      return archive;
    };
    const titles = async (audience: "STUDENT" | "FACULTY", filter = {}) =>
      (await listPortalArchive(audience, filter)).items.map((item) => item.assignmentTitle).sort();
    const link = (title: string, enrollmentId = enrollment.one) =>
      linkArchiveItem({ ...at(itemId(title)), enrollmentId });
    let target = "";
    const grant = (title: string, granted = true) =>
      setArchiveFacultyGrant({ ...at(itemId(title)), facultyId: professor, granted, target });
    const download = (audience: "STUDENT" | "FACULTY", id: string, archive = threeFiles()) =>
      downloadArchiveFile(Promise.resolve({ id }), undefined, archive, portalAccess(audience));
    const portalAudits = () =>
      value(`SELECT coalesce(string_agg(action || ':' || result, ',' ORDER BY action, result), '')
        FROM academic_archive_access_log WHERE action LIKE '%\\_DOWNLOAD';`);
    const asApprover = async (work: () => Promise<unknown>) => {
      const before = mocks.session;
      login("approver");
      await work();
      mocks.session = before;
    };

    beforeEach(() => {
      vi.stubEnv("ACADEMIC_ARCHIVE_STUDENT_ENABLED", "true");
      vi.stubEnv("ACADEMIC_FACULTY_REVIEW_ENABLED", "true");
      vi.stubEnv("ACADEMIC_ARCHIVE_FACULTY_ENABLED", "true");
    });

    it("#161 SQL이 없으면 교수 허용은 거부되고 교수 목록은 비어 있다", async () => {
      await sync(threeFiles());
      await expect(grant("합성 과제")).rejects.toMatchObject({ code: "FACULTY_UNLINKED" });
      expect((await getArchiveItem(itemId("합성 과제"))).faculty).toEqual({
        grants: [],
        candidates: [],
      });
      login("faculty", "FACULTY");
      await expect(titles("FACULTY")).resolves.toEqual([]);
    });

    it("학생은 본인에게 직접 연결된 최종본만 보고 내려받는다", async () => {
      await sync(threeFiles());
      await link("합성 과제");
      await link("합성 조별 과제", enrollment.two);
      await link("합성 초안 과제");
      const id = itemId("합성 과제");

      login("student");
      const { items } = await listPortalArchive("STUDENT");
      // 이전 버전과 다른 조원에게만 연결한 조 과제는 보이지 않습니다.
      expect(items.map((item) => item.assignmentTitle)).toEqual(["합성 과제"]);
      expect(items[0].fileName).toBe("과거 과제.pdf");
      expect(Object.keys(items[0]).sort()).toEqual(
        [
          "id",
          "cohort",
          "classDate",
          "submittedDate",
          "professor",
          "field",
          "assignmentTitle",
          "unit",
          "versionStatus",
          "fileName",
          "sizeBytes",
          "unavailable",
        ].sort(),
      );
      expect(JSON.stringify(items)).not.toMatch(/가상학생|synthetic-file|[0-9a-f]{64}/);
      await expect(
        titles("STUDENT", { cohort: 18, field: "고전", title: "과제" }),
      ).resolves.toEqual(["합성 과제"]);
      await expect(titles("STUDENT", { classDate: "2025-03-09" })).resolves.toEqual([]);
      const response = await download("STUDENT", id);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("a");
      for (const title of ["합성 조별 과제", "합성 초안 과제"]) {
        expect((await download("STUDENT", itemId(title))).status).toBe(404);
      }

      for (const who of ["studentTwo", "studentOther"] as const) {
        login(who);
        expect((await download("STUDENT", id)).status, who).toBe(404);
      }
      login("studentOther");
      await expect(titles("STUDENT")).resolves.toEqual([]);
      for (const [who, role, status] of [
        [null, "", 401],
        ["admin", "ADMIN", 403],
        ["faculty", "FACULTY", 403],
        ["pending", "PENDING", 403],
      ] as const) {
        login(who, role);
        expect((await download("STUDENT", id)).status).toBe(status);
        await expect(titles("STUDENT")).rejects.toMatchObject({ code: "FORBIDDEN" });
      }
      // 세션이 MEMBER여도 DB에서 철회된 계정·종료한 학적은 거부합니다.
      login("student");
      for (const [revoke, restore] of [
        ["users SET role='PENDING'", "users SET role='MEMBER'"],
        ["cohort_enrollments SET ended_at=now()", "cohort_enrollments SET ended_at=NULL"],
      ]) {
        const where = revoke.startsWith("users")
          ? `WHERE id='${ids.student}'`
          : `WHERE id='${enrollment.one}'`;
        value(`UPDATE ${revoke} ${where};`);
        await expect(titles("STUDENT")).resolves.toEqual([]);
        expect((await download("STUDENT", id)).status).toBe(404);
        value(`UPDATE ${restore} ${where};`);
      }
      expect(portalAudits()).toBe("STUDENT_DOWNLOAD:AUTHORIZED");
    });

    it("연결 해제·재확인·플래그 비활성은 곧바로 학생 열람을 막는다", async () => {
      const archive = threeFiles();
      await sync(archive);
      await link("합성 과제");
      const id = itemId("합성 과제");
      archive.provider.files.set(FILE_A, { name: "synthetic.pdf", content: "a2", revision: "2" });
      login("student");
      // 동기화 전에는 저장한 해시와 달라 전달하지 않습니다.
      expect((await download("STUDENT", id, archive)).status).toBe(409);
      await asApprover(() => sync(archive));
      await expect(titles("STUDENT")).resolves.toEqual([]);
      expect((await download("STUDENT", id, archive)).status).toBe(404);

      await asApprover(() => link("합성 과제"));
      await expect(titles("STUDENT")).resolves.toEqual(["합성 과제"]);
      await asApprover(() => unlinkArchiveItem({ ...at(id), enrollmentId: enrollment.one }));
      await expect(titles("STUDENT")).resolves.toEqual([]);
      expect((await download("STUDENT", id, archive)).status).toBe(404);

      await asApprover(() => link("합성 과제"));
      vi.stubEnv("ACADEMIC_ARCHIVE_STUDENT_ENABLED", "false");
      vi.stubEnv("ACADEMIC_ARCHIVE_FACULTY_ENABLED", "false");
      await expect(titles("STUDENT")).rejects.toMatchObject({ code: "DISABLED" });
      expect((await download("STUDENT", id, archive)).status).toBe(404);
      login("approver");
      await expect(grant("합성 과제")).rejects.toMatchObject({ code: "DISABLED" });
      expect((await getArchiveItem(id)).faculty).toBeNull();
      // 감사 함수는 서버 인가를 건너뛰어도 연결이 없으면 기록을 거부합니다.
      expect(
        run(`SELECT log_academic_archive_portal_download('${ids.studentTwo}','STUDENT',
          gen_random_uuid(),'${id}','AUTHORIZED');`).stderr,
      ).toContain("archive_forbidden");
    });

    it("교수는 유효한 계정 연결과 항목별 허용이 모두 있어야 본다", async () => {
      value(`CREATE TABLE schedule_events(id uuid PRIMARY KEY, cohort_id uuid REFERENCES cohorts(id),
          event_date timestamp NOT NULL DEFAULT TIMESTAMP '2025-03-07 16:00');
        CREATE TABLE schedule_sessions(id uuid PRIMARY KEY,
          schedule_event_id uuid NOT NULL REFERENCES schedule_events(id), faculty_id uuid REFERENCES faculty(id));
        CREATE TABLE assignments(id uuid PRIMARY KEY, cohort_id uuid NOT NULL REFERENCES cohorts(id),
          schedule_event_id uuid REFERENCES schedule_events(id), schedule_session_id uuid,
          title text NOT NULL, status text NOT NULL, due_at timestamptz);`);
      value(source("migrate-academic-staff-assignments.sql"));
      value(source("migrate-academic-faculty-reviewers.sql"));
      const archive = threeFiles();
      await sync(archive);
      const id = itemId("합성 과제");
      // 계정 연결 전에는 허용할 수 없습니다.
      await expect(grant("합성 과제")).rejects.toMatchObject({ code: "FACULTY_UNLINKED" });
      value(`INSERT INTO academic_faculty_account_links(faculty_id,user_id,valid_from,
        verification_method,evidence_reference,verified_by_user_id) VALUES ('${professor}',
        '${ids.faculty}',now() - interval '1 hour','IN_PERSON',gen_random_uuid(),'${ids.approver}');`);

      login("faculty", "FACULTY");
      // 시트 교수 표기·FACULTY 역할·계정 연결만으로는 아무것도 보이지 않습니다.
      await expect(titles("FACULTY")).resolves.toEqual([]);
      expect((await download("FACULTY", id)).status).toBe(404);
      await expect(grant("합성 과제")).rejects.toMatchObject({ code: "FORBIDDEN" });

      login("approver");
      expect((await getArchiveItem(id)).faculty?.candidates).toEqual([]);
      const designate = () =>
        value(`INSERT INTO academic_class_reviewer_designations
        (faculty_id,schedule_event_id,valid_from,designated_by_user_id)
        SELECT '${professor}',id,now(),'${ids.approver}' FROM schedule_events;`);
      value(`INSERT INTO schedule_events VALUES(gen_random_uuid(),'${cohort18}');
        INSERT INTO assignments(id,cohort_id,schedule_event_id,title,status)
        SELECT gen_random_uuid(),cohort_id,id,'합성 검토 과제','PUBLISHED' FROM schedule_events;`);
      designate();
      const options = (await getArchiveItem(id)).faculty!.candidates;
      expect(options).toEqual([
        {
          facultyId: professor,
          name: "합성 교수",
          target: expect.any(String),
          assignmentTitle: "합성 검토 과제",
        },
      ]);
      target = options[0].target;
      await expect(grant("합성 초안 과제")).rejects.toMatchObject({ code: "NOT_GRANTABLE" });
      await grant("합성 과제");
      login("faculty", "FACULTY");
      await expect(titles("FACULTY")).resolves.toEqual(["합성 과제"]);
      await expect(titles("FACULTY", { version: "UNKNOWN" })).resolves.toEqual([]);
      expect((await download("FACULTY", id)).status).toBe(200);
      expect((await download("FACULTY", itemId("합성 조별 과제"))).status).toBe(404);
      login("admin", "ADMIN");
      await expect(titles("FACULTY")).resolves.toEqual([]);
      expect((await download("FACULTY", id)).status).toBe(404);

      login("faculty", "FACULTY");
      value("UPDATE schedule_events SET event_date = event_date + interval '1 day'");
      await expect(titles("FACULTY")).resolves.toEqual([]);
      expect((await download("FACULTY", id)).status).toBe(404);
      value("UPDATE schedule_events SET event_date = DEFAULT");
      // 원본이 바뀌면 다시 허용해야 합니다.
      archive.provider.files.set(FILE_A, { name: "synthetic.pdf", content: "a2", revision: "2" });
      login("approver");
      await sync(archive);
      expect((await getArchiveItem(id)).faculty?.grants).toEqual([
        {
          facultyId: professor,
          name: "합성 교수",
          assignmentTitle: "합성 검토 과제",
          needsRecheck: true,
          linked: true,
          target,
        },
      ]);
      login("faculty", "FACULTY");
      await expect(titles("FACULTY")).resolves.toEqual([]);
      login("approver");
      await grant("합성 과제");
      login("faculty", "FACULTY");
      await expect(titles("FACULTY")).resolves.toEqual(["합성 과제"]);

      login("approver");
      // 지정이 끝나고 같은 교수가 새로 지정되어도 과거 허용은 재사용하지 않습니다.
      value(`UPDATE academic_class_reviewer_designations SET valid_to=now(), ended_at=now(),
        ended_by_user_id='${ids.approver}', end_reason='담당 변경';`);
      login("faculty", "FACULTY");
      await expect(titles("FACULTY")).resolves.toEqual([]);
      expect((await download("FACULTY", id, archive)).status).toBe(404);
      designate();
      expect((await download("FACULTY", id, archive)).status).toBe(404);
      login("approver");
      vi.stubEnv("ACADEMIC_ARCHIVE_FACULTY_ENABLED", "false");
      await grant("합성 과제", false);
      vi.stubEnv("ACADEMIC_ARCHIVE_FACULTY_ENABLED", "true");
      await expect(grant("합성 과제")).rejects.toMatchObject({ code: "FACULTY_UNLINKED" });
      target = (await getArchiveItem(id)).faculty!.candidates[0].target;
      login("faculty", "FACULTY");
      await expect(titles("FACULTY")).resolves.toEqual([]);
      expect((await download("FACULTY", id, archive)).status).toBe(404);

      login("approver");
      await grant("합성 과제");
      // 동명이인인 두 번째 교수도 같은 수업을 검토하지만 해당 파일의 허용은 별개입니다.
      const other = "16400000-0000-4000-8000-0000000000f2";
      value(`INSERT INTO users VALUES ('${ids.facultyTwo}','FACULTY');
        INSERT INTO faculty VALUES ('${other}','합성 교수');
        INSERT INTO academic_faculty_account_links(faculty_id,user_id,valid_from,
          verification_method,evidence_reference,verified_by_user_id) VALUES
          ('${other}','${ids.facultyTwo}',now(),'IN_PERSON',gen_random_uuid(),'${ids.approver}');
        INSERT INTO academic_class_reviewer_designations(faculty_id,schedule_event_id,valid_from,designated_by_user_id)
          SELECT '${other}',id,now(),'${ids.approver}' FROM schedule_events;`);
      expect((await getArchiveItem(id)).faculty?.candidates.map((c) => c.facultyId)).toEqual([
        other,
      ]);
      login("facultyTwo", "FACULTY");
      await expect(titles("FACULTY")).resolves.toEqual([]);
      expect((await download("FACULTY", id, archive)).status).toBe(404);
      login("faculty", "FACULTY");
      await expect(titles("FACULTY")).resolves.toEqual(["합성 과제"]);
      value(`UPDATE academic_faculty_account_links SET valid_to=now(), ended_at=now(),
        ended_by_user_id='${ids.approver}', end_reason='합성 종료';`);
      login("faculty", "FACULTY");
      await expect(titles("FACULTY")).resolves.toEqual([]);
      expect((await download("FACULTY", id, archive)).status).toBe(404);
      login("approver");
      expect((await getArchiveItem(id)).faculty?.grants[0].linked).toBe(false);
      expect(
        run(`SELECT log_academic_archive_portal_download('${ids.faculty}','FACULTY',
          gen_random_uuid(),'${id}','FAILED');`).stderr,
      ).toContain("archive_forbidden");
    });
  });
});
