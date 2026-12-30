// @vitest-environment node
/** #718 두 기수의 자료를 같은 DB에 넣고 실제 읽기·생성 SQL을 검증합니다. */
import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { afterEach, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { createQaPostgres } from "../support/resource-qa-postgres.mjs";
import { classMaterialReadFilter } from "@/features/class-materials/access";
import { uploadScope } from "@/features/class-materials/scope";

const bin = process.env.HRA_TEST_PG_BIN;
const dialect = new PgDialect();
afterEach(() => {
  vi.unstubAllEnvs();
});
function enable() {
  vi.stubEnv("CLASS_MATERIAL_SCOPE_ENABLED", "true");
  vi.stubEnv("ACADEMIC_ENABLED", "true");
  vi.stubEnv("ACADEMIC_FACULTY_REVIEW_ENABLED", "true");
}
it("학사 비활성·설정 오타는 전체 공개로 돌아가지 않는다", () => {
  enable();
  vi.stubEnv("ACADEMIC_ENABLED", "false");
  const filter = () => dialect.sqlToQuery(classMaterialReadFilter({ id: "a", role: "MEMBER" })).sql;
  expect(filter()).toBe("false");
  vi.stubEnv("CLASS_MATERIAL_SCOPE_ENABLED", "typo");
  expect(filter()).toBe("false");
  vi.stubEnv("CLASS_MATERIAL_SCOPE_ENABLED", "false");
  expect(filter()).toContain("to_regclass");
});

it.skipIf(!bin)(
  "20·21기 재학생, 교수, 관리자, 미분류와 권한 변경",
  async () => {
    enable();
    const cluster = createQaPostgres(bin!);
    const run = async (sql: string) => cluster.sql(sql);
    const id = (n: number) => `71000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const query = async (condition: ReturnType<typeof uploadScope>) => {
      const q = dialect.sqlToQuery(condition);
      // 고정된 합성 자료만 사용하는 로컬 회귀입니다.
      return run(
        q.sql.replace(
          /\$(\d+)/g,
          (_, n) => "'" + String(q.params[Number(n) - 1]).replaceAll("'", "''") + "'",
        ),
      );
    };
    const read = (n: number, role = "MEMBER") => {
      const predicate = classMaterialReadFilter({ id: id(n), role });
      return query(sql`select title from class_materials where ${predicate} order by title`);
    };
    try {
      await run(`create table users(id uuid primary key, role text, cohort_id uuid);
      create table cohorts(id uuid primary key);
      create table schedule_events(id uuid primary key,cohort_id uuid,event_date timestamp,event_type text);
      create table class_materials(id uuid primary key,title text,audience text);
      create table academic_students(id uuid,user_id uuid);
      create table cohort_enrollments(student_id uuid,cohort_id uuid,status text,ended_at timestamp,enrolled_at timestamp,created_at timestamp);
      create table academic_faculty_account_links(user_id uuid,faculty_id uuid,valid_from timestamp,valid_to timestamp);
      create table academic_class_reviewer_designations(faculty_id uuid,schedule_event_id uuid,schedule_session_id uuid,designated_by_user_id uuid,valid_from timestamp,valid_to timestamp);
      insert into users values ('${id(9)}','ADMIN',null);
      insert into class_materials values ('${id(8)}','unassigned','STUDENT');`);
      const migration = readFileSync("scripts/migrate-class-material-scopes.sql", "utf8");
      await run(migration);
      await run(migration);
      await expect(
        run(`insert into class_materials values ('${id(7)}','blocked','STUDENT')`),
      ).rejects.toThrow();
      for (const n of [20, 21]) {
        await run(`begin; insert into cohorts values ('${id(n)}');
      insert into schedule_events values ('${id(n)}','${id(n)}','2026-03-07 16:00','CLASS');
      insert into users values ('${id(n)}','MEMBER','${id(n)}'),('${id(n + 10)}','FACULTY',null);
      insert into academic_students values ('${id(n)}','${id(n)}');
      insert into cohort_enrollments values ('${id(n)}','${id(n)}','ENROLLED',null,now(),now());
      insert into academic_faculty_account_links values ('${id(n + 10)}','${id(n + 10)}',now(),null);
      insert into academic_class_reviewer_designations values ('${id(n + 10)}','${id(n)}',null,'${id(9)}',now(),null);
      insert into class_materials values ('${id(n)}','${n}A','STUDENT'),('${id(n + 10)}','${n}B','FACULTY');
      insert into class_material_scopes values ('${id(n)}','${id(n)}','${id(n)}'),('${id(n + 10)}','${id(n)}','${id(n)}');commit;`);
      }
      for (const n of [20, 21]) {
        expect(await read(n)).toBe(n + "A");
        expect(await read(n + 10, "FACULTY")).toBe(n + "A\n" + n + "B");
        expect(await query(uploadScope(id(n + 10), "2026-03-08"))).toBe(id(n) + "|" + id(n));
      }
      expect(await read(9, "ADMIN")).toBe("20A\n20B\n21A\n21B\nunassigned");
      await run(
        "update users set cohort_id=null; update academic_class_reviewer_designations set valid_to=now()",
      );
      expect(await read(20)).toBe("");
      expect(await read(30, "FACULTY")).toBe("");
      vi.stubEnv("CLASS_MATERIAL_SCOPE_ENABLED", "false");
      expect(await read(21)).toBe("");
    } finally {
      cluster.close();
    }
  },
  60000,
);
