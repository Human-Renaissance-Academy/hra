/**
 * 수동 QA(`run.mjs --manual`)에만 더하는 합성 표본입니다. 자동 시험의 기본 fixture는 바꾸지 않습니다.
 * 제출은 실제 업로드 발급·검증·최종화 SQL 함수로 확정하고, 파일은 이번 실행의 loopback 저장소에만 둡니다.
 */
import { randomUUID } from "node:crypto";
import { generateClientTokenFromReadWriteToken } from "@vercel/blob/client";
import { academicBlobApiOrigin, academicBlobApiPath } from "../academic-private-store.mjs";
import { resourceQaPdfBytes, resourceQaPdfSha256 } from "../resource-qa-pdf.mjs";
import { personas, qaIds } from "./personas.mjs";

export const manualSampleTitles = {
  open: "QA 진행 중 과제(A 제출 완료·B 미제출)",
  closed: "QA 마감 과제(A 제출 완료·B 미제출)",
};

/** 브라우저 업로드와 같은 서명 token으로 loopback 저장소에만 파일을 넣습니다. */
async function upload(store, token, key, bytes) {
  const grant = await generateClientTokenFromReadWriteToken({
    token,
    pathname: key,
    maximumSizeInBytes: bytes.length,
    allowedContentTypes: ["application/pdf"],
    validUntil: Date.now() + 60_000,
    addRandomSuffix: false,
    allowOverwrite: false,
  });
  const url = `${store.origin}${academicBlobApiPath}/?pathname=${encodeURIComponent(key)}`;
  const response = await fetch(url, {
    method: "PUT",
    headers: {
      "x-hra-test-blob-origin": academicBlobApiOrigin,
      authorization: `Bearer ${grant}`,
      "x-vercel-blob-access": "private",
      "x-content-type": "application/pdf",
    },
    body: bytes,
  });
  if (!response.ok) throw new Error(`QA_SAMPLE_UPLOAD_${response.status}`);
  return (await response.json()).etag;
}

export async function installManualSamples(cluster, store, token) {
  const { studentA, manager } = personas;
  cluster.sql(`
    INSERT INTO schedule_events(id,cohort_id,title,event_date,event_type)
      VALUES('${randomUUID()}','${qaIds.cohortB}','21기 시험 수업',now()+interval '7 days','CLASS');
    INSERT INTO class_logs(id,title,content,class_date,cohort_id,author_id)
      VALUES('${randomUUID()}','21기 시험 일지','시험 일지 본문',now(),'${qaIds.cohortB}','${personas.studentB.id}');
  `);
  const bytes = resourceQaPdfBytes();
  for (const [state, title] of Object.entries(manualSampleTitles)) {
    const assignment = randomUUID();
    cluster.sql(`INSERT INTO assignments(id,cohort_id,title,due_at,created_by_user_id)
      VALUES('${assignment}','${qaIds.cohortA}','${title}',clock_timestamp()+interval '7 days','${manager.id}');`);
    cluster.sql(`SELECT publish_academic_assignment('${assignment}','${manager.id}');`);
    const target = cluster.sql(`SELECT t.id FROM assignment_targets t
      JOIN cohort_enrollments e ON e.id=t.enrollment_id JOIN academic_students s ON s.id=e.student_id
      WHERE t.assignment_id='${assignment}' AND s.user_id='${studentA.id}'`);
    const intent = cluster.sql(`SELECT issue_academic_assignment_upload(
      '${randomUUID()}','${target}','${studentA.id}','합성 과제.pdf',${bytes.length})`);
    const key = cluster.sql(
      `SELECT storage_key FROM assignment_upload_intents WHERE id='${intent}'`,
    );
    const etag = await upload(store, token, key, bytes);
    cluster.sql(`SELECT verify_authorized_academic_upload(
      '${intent}','${studentA.id}','${resourceQaPdfSha256()}','${etag}')`);
    cluster.sql(`SELECT complete_academic_assignment_submission(
      '${target}','${studentA.id}','${intent}','${randomUUID()}',true)`);
    if (state === "closed") {
      cluster.sql(`UPDATE assignments SET status='CLOSED' WHERE id='${assignment}'`);
    }
  }
}
