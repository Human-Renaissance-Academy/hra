/**
 * QA 격리 환경의 합성 계정·식별자 목록입니다. 새 값을 만들기보다 기존 G1 fixture의 계정을 재사용합니다.
 * 부작용 없는 상수만 담아 Playwright·Jest·Node 어디서든 import할 수 있습니다.
 */
import { academicG1Actors, academicG1Ids } from "../academic-g1-fixture.mjs";
import { qaPassword } from "../resource-qa-postgres.mjs";
import { ids as contentIds } from "../site-route-fixture.mjs";

export const personaPassword = qaPassword;

/** manager는 학사 승인자(FACULTY), admin은 학사 승인 권한이 없는 홈페이지 관리자입니다. */
export const personas = {
  ...academicG1Actors,
  unassigned: {
    id: "10000000-0000-4000-8000-000000000009",
    email: "unassigned@qa.invalid",
    role: "MEMBER",
  },
};

export const resourceBlobHost = "qaresource.private.blob.vercel-storage.com";
export const academicBlobHost = "academicg1qa.private.blob.vercel-storage.com";

export const qaIds = {
  ...academicG1Ids,
  content: contentIds,
  materialFaculty: "81000000-0000-4000-8000-000000000001",
  weeklyOtherCohort: "81000000-0000-4000-8000-000000000002",
};
