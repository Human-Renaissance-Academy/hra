/**
 * 교수진·관리자 공용 강의자료 생성의 PostgreSQL 쓰기를 소유합니다.
 * 관리자 저장소를 의존하지 않고 기존 INSERT 체인과 값 순서를 유지합니다.
 */
import "server-only";
import { sql } from "drizzle-orm";
import { materialScopeMode, uploadScope } from "../scope";
import { db } from "@/lib/db";
import { classMaterials } from "@/lib/db/schema";

export type ClassMaterialUpload = {
  readonly title: string;
  readonly fileUrl: string;
  readonly fileName: string;
  readonly weekNumber: number | null;
  readonly lectureTitle: string | null;
  readonly audience: "FACULTY" | "STUDENT";
  readonly classDate: Date | null;
};

/** 업로드 참조 검증 뒤 세션 주체를 작성자로 저장합니다. */
export async function insertMaterial(input: ClassMaterialUpload, userId: string): Promise<void> {
  const mode = materialScopeMode();
  if (mode !== "legacy") {
    if (mode !== "active" || !input.classDate) throw new Error("MATERIAL_SCOPE_REQUIRED");
    const date = input.classDate.toISOString().slice(0, 10);
    // 후보가 정확히 하나일 때만 자료와 범위를 같은 SQL 문으로 저장합니다.
    const result = await db.execute(sql`with candidates as (${uploadScope(userId, date)}),
      chosen as (select * from candidates where (select count(*) from candidates)=1),
      saved as (
        insert into public.class_materials(title,file_url,file_name,week_number,lecture_title,audience,uploaded_by_id,class_date)
        select ${input.title},${input.fileUrl},${input.fileName},${input.weekNumber},${input.lectureTitle},${input.audience},${userId},${date}::date from chosen returning id
      ) insert into public.class_material_scopes(material_id,event_id,cohort_id)
        select saved.id,chosen.id,chosen.cohort_id from saved cross join chosen returning material_id`);
    if (result.rows.length !== 1) throw new Error("MATERIAL_SCOPE_REQUIRED");
    return;
  }
  await db.insert(classMaterials).values({
    title: input.title,
    fileUrl: input.fileUrl,
    fileName: input.fileName,
    weekNumber: input.weekNumber,
    lectureTitle: input.lectureTitle,
    audience: input.audience,
    uploadedById: userId,
    classDate: input.classDate,
  });
}
