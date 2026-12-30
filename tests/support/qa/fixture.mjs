/**
 * 실제 전체 스키마(drizzle export + 저장소의 추가 SQL)와 합성 데이터를 새 격리 클러스터에 설치합니다.
 * 읽기 감사 fixture(site-route)를 그대로 쓰고 QA에 필요한 계정·자료만 더합니다.
 * 겨울합숙 실습 fixture(practice)와는 별개이며 서로의 계약을 바꾸지 않습니다.
 */
import { readFileSync } from "node:fs";
import { hashSync } from "bcryptjs";
import { exportQaSchemaSql } from "../qa-schema-export.mjs";
import { installSiteRouteFixture } from "../site-route-fixture.mjs";
import { personaPassword, personas, qaIds, resourceBlobHost } from "./personas.mjs";

/** 모든 값은 이 폴더의 고정 상수이며 외부 입력을 SQL로 만들지 않습니다. */
export function installQaEnvironmentFixture(cluster, repository) {
  installSiteRouteFixture(cluster, repository, exportQaSchemaSql(repository));
  for (const file of [
    "sql/markdown-image-references.sql",
    "migrate-287-rate-limit-reservation-index.sql",
    "migrate-mobile-sessions.sql",
    "migrate-class-log-documents.sql",
    "migrate-class-log-document-requests.sql",
    // 아카이브의 교수 열람은 #165 운영 인력·#161 계정 연결 표를 씁니다.
    "migrate-academic-staff-assignments.sql",
    "migrate-academic-faculty-reviewers.sql",
    "migrate-academic-archive.sql",
  ]) {
    cluster.sql(readFileSync(`${repository}/scripts/${file}`, "utf8"));
  }
  const hash = hashSync(personaPassword, 12);
  const file = `https://${resourceBlobHost}/qa/sample.pdf`;
  const { unassigned, studentB, faculty } = personas;
  cluster.sql(`
    UPDATE users SET password_hash='${hash}';
    UPDATE cohorts SET name='20기' WHERE id='${qaIds.cohortA}';
    UPDATE cohorts SET name='21기' WHERE id='${qaIds.cohortB}';
    UPDATE users SET cohort_id='${qaIds.cohortB}' WHERE id='${studentB.id}';
    INSERT INTO users(id,name,email,password_hash,role)
      VALUES('${unassigned.id}','QA 기수 미배정','${unassigned.email}','${hash}','MEMBER');
    UPDATE class_materials SET file_url='${file}';
    UPDATE guidebooks SET file_url='${file}';
    UPDATE weekly_texts SET file_url='${file}', file_name='시험.pdf';
    INSERT INTO class_materials(id,title,file_url,file_name,audience,uploaded_by_id,class_date)
      VALUES('${qaIds.materialFaculty}','교수용 시험 강의자료','${file}','교수용.pdf','FACULTY','${faculty.id}',now());
    INSERT INTO weekly_texts(id,title,body,cohort_id,text_type,class_date,file_url,file_name)
      VALUES('${qaIds.weeklyOtherCohort}','다른 기수 시험 텍스트','시험 본문','${qaIds.cohortB}','고전명작',now(),'${file}','다른 기수.pdf');
  `);
}
