/** 학생 과제·제출 파일의 API v1 인가가 Web 쿠키와 모바일 Bearer에서 같은지 역할별로 확인합니다. */
import { academicG1Actors as actors, academicG1Ids as ids } from "./academic-g1-fixture.mjs";
import { check, hash, pass, webLogin } from "./mobile-bearer-http.mjs";

/** 요청 식별자를 뺀 상태·본문(파일은 해시)만 비교 대상으로 남깁니다. */
async function observe(h, path, headers) {
  const response = await h.request(path, { headers });
  if (!response.headers.get("content-type")?.includes("application/json"))
    return { status: response.status, body: hash(Buffer.from(await response.arrayBuffer())) };
  const body = await response.json();
  if (body.error) delete body.error.requestId;
  return { status: response.status, body };
}

export async function verifyAcademicParity({ http: h, cluster, origin }, submitted) {
  // 앞선 여정과 독립된 사례이므로 로그인·조회 예산을 비우고 시작합니다.
  cluster.sql("TRUNCATE rate_limit_events");
  const list = "/api/v1/assignments";
  const detail = `${list}/${ids.active}`;
  const own = `${detail}/submission`;
  const file = `/api/v1/submissions/${submitted.submissionId}/files/${submitted.file.fileId}`;
  const paths = [list, detail, own, file, `${list}/${ids.other}`, `${list}/${ids.draft}`];
  // 목록, 상세, 본인 제출, 다른 학생의 파일, 다른 기수 과제, 미공개 과제 순서입니다.
  const expected = {
    studentA: [200, 200, 200, 200, 404, 404],
    peerA: [200, 200, 200, 404, 404, 404],
    studentB: [200, 404, 404, 404, 200, 404],
    manager: [403, 403, 403, 200, 403, 403],
    faculty: [403, 403, 403, 403, 403, 403],
    admin: [403, 403, 403, 403, 403, 403],
  };
  const compare = async (name, sessions, statuses) => {
    const seen = [];
    for (const [index, path] of paths.entries()) {
      const cookie = await observe(h, path, { Cookie: sessions.cookie });
      const bearer = await observe(h, path, h.bearer(sessions.bearer));
      check(
        JSON.stringify(cookie) === JSON.stringify(bearer),
        `PARITY_${name.toUpperCase()}_${index}`,
      );
      check(
        cookie.status === statuses[index],
        `PARITY_${name.toUpperCase()}_${index}_${cookie.status}`,
      );
      seen.push(cookie);
    }
    return seen;
  };
  const sessions = {};
  const results = {};
  for (const [name, statuses] of Object.entries(expected)) {
    sessions[name] = { cookie: await webLogin(origin, name), bearer: await h.login(name) };
    results[name] = await compare(name, sessions[name], statuses);
  }
  // 같은 기수 동료의 목록·제출 응답에는 본인이 아닌 제출 식별자가 없어야 합니다.
  check(
    !JSON.stringify(results.peerA.slice(0, 3)).includes(submitted.submissionId),
    "PARITY_PEER_SUBMISSION_HIDDEN",
  );
  for (const path of paths) check((await observe(h, path, {})).status === 401, "PARITY_ANONYMOUS");
  // 승인 대기로 낮추면 기존 쿠키와 Bearer 모두 다음 요청부터 거절합니다.
  cluster.sql(`UPDATE users SET role='PENDING' WHERE id='${actors.studentB.id}'`);
  await compare(
    "demoted",
    sessions.studentB,
    paths.map(() => 403),
  );
  cluster.sql(`UPDATE users SET role='MEMBER' WHERE id='${actors.studentB.id}'`);
  cluster.sql("TRUNCATE rate_limit_events");
  pass("ACADEMIC_TRANSPORT_PARITY");
}
