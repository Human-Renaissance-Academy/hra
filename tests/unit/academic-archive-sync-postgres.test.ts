// @vitest-environment node
/**
 * #164 아카이브 동기화·연결·인가의 실제 PostgreSQL 회귀입니다.
 * 소유 임시 클러스터(HRA_TEST_PG_BIN)에 최소 users·cohorts 표, G1 학적 SQL, 아카이브 SQL만 설치합니다.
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
  listArchiveItems,
  previewArchiveSync,
  unlinkArchiveItem,
} from "@/features/academics/archive/application-service";
import { createFakeArchiveProvider } from "@/features/academics/archive/fake-provider";

const bin = process.env.HRA_TEST_PG_BIN;
const source = (name: string) =>
  readFileSync(new URL(`../../scripts/${name}`, import.meta.url), "utf8");

const ids = {
  approver: "16400000-0000-4000-8000-000000000001",
  admin: "16400000-0000-4000-8000-000000000002",
  faculty: "16400000-0000-4000-8000-000000000003",
  pending: "16400000-0000-4000-8000-000000000004",
};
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
  return { provider, synthetic: true };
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
      CREATE TABLE cohorts(id uuid PRIMARY KEY, name varchar(100) NOT NULL);`);
    value(source("migrate-academic-students.sql"));
    value(source("migrate-academic-archive.sql"));
    value(`INSERT INTO users VALUES ('${ids.approver}','MEMBER'),('${ids.admin}','ADMIN'),
        ('${ids.faculty}','FACULTY'),('${ids.pending}','PENDING');
      INSERT INTO cohorts VALUES ('${cohort18}','18기'),('${cohort19}','19기');
      INSERT INTO academic_students(id,display_name) VALUES
        ('${enrollment.one}','합성 학생1'),('${enrollment.two}','합성 학생2'),('${enrollment.other}','합성 학생3');
      INSERT INTO cohort_enrollments(id,student_id,cohort_id) VALUES
        ('${enrollment.one}','${enrollment.one}','${cohort18}'),
        ('${enrollment.two}','${enrollment.two}','${cohort18}'),
        ('${enrollment.other}','${enrollment.other}','${cohort19}');`);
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
      ALTER TABLE academic_archive_access_log DISABLE TRIGGER USER;
      TRUNCATE academic_archive_items, academic_archive_links, academic_archive_access_log;
      ALTER TABLE academic_archive_items ENABLE TRIGGER USER;
      ALTER TABLE academic_archive_links ENABLE TRIGGER USER;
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
    const real = { provider: archive.provider, synthetic: false };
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
});
