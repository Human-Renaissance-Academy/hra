/**
 * 겨울합숙 실습 환경(#660)의 합성 계정·공개 콘텐츠·보호 자료입니다.
 *
 * 역할:
 * - 새 격리 PostgreSQL에만 넣습니다. 실제 인물·연락처·자료를 복사하지 않고 `.invalid` 도메인을 씁니다.
 * - 계정·비밀번호·접근 확인 주소는 실행기(scripts/practice.mjs)와 --check가 함께 읽습니다.
 */
import { hashSync } from "bcryptjs";

// 이 비밀번호는 격리 DB에만 존재하는 공개 실습 값입니다.
export const practicePassword = "practice-only-password";
export const practiceBlobHost = "practice.private.blob.vercel-storage.com";
export const practiceBlobToken = "practice-local-only";

const id = (group, number) => `7${group}000000-0000-4000-8000-${String(number).padStart(12, "0")}`;

export const practiceAccounts = {
  PENDING: { id: id(1, 1), name: "실습 승인대기", email: "pending@practice.invalid" },
  MEMBER: { id: id(1, 2), name: "실습 회원", email: "member@practice.invalid" },
  FACULTY: { id: id(1, 3), name: "실습 교수", email: "faculty@practice.invalid" },
  ADMIN: { id: id(1, 4), name: "실습 관리자", email: "admin@practice.invalid" },
};

const cohortA = id(2, 1);
const cohortB = id(2, 2);
const materialStudent = id(3, 1);
const materialFaculty = id(3, 2);
const weeklyOwn = id(4, 1);
const weeklyOther = id(4, 2);

const download = (kind, resourceId) => `/api/resources/${kind}/${resourceId}/download`;

/**
 * 보호 자료의 역할별 기대 결과입니다. 200은 합성 PDF 수신, 404는 없는 자료처럼 거부,
 * 문자열은 해당 경로로 이동(307)입니다. 문서의 접근 확인 표와 같은 내용입니다.
 */
export const practiceAccessCases = [
  {
    label: "회원용 강의자료",
    path: download("class-materials", materialStudent),
    expected: { 비로그인: "/login", PENDING: "/pending", MEMBER: 200, FACULTY: 200, ADMIN: 200 },
  },
  {
    label: "교수용 강의자료",
    path: download("class-materials", materialFaculty),
    expected: { 비로그인: "/login", PENDING: "/pending", MEMBER: 404, FACULTY: 200, ADMIN: 200 },
  },
  {
    label: "1기 주차별 텍스트 첨부(실습 회원의 기수)",
    path: download("weekly-texts", weeklyOwn),
    expected: { 비로그인: "/login", PENDING: "/pending", MEMBER: 200, FACULTY: 200, ADMIN: 200 },
  },
  {
    label: "2기 주차별 텍스트 첨부(다른 기수)",
    path: download("weekly-texts", weeklyOther),
    expected: { 비로그인: "/login", PENDING: "/pending", MEMBER: 404, FACULTY: 200, ADMIN: 200 },
  },
];

/** 이 모듈의 고정 상수만 SQL 문자열로 만들며 외부 입력은 받지 않습니다. */
const literal = (value) => `'${String(value).replaceAll("'", "''")}'`;

/** 실제 스키마가 설치된 새 격리 클러스터에 합성 데이터를 넣습니다. */
export function installPracticeFixture(cluster) {
  const hash = literal(hashSync(practicePassword, 12));
  const accounts = Object.entries(practiceAccounts)
    .map(([role, user]) => {
      const cohort = role === "MEMBER" ? literal(cohortA) : "NULL";
      return `(${literal(user.id)}, ${literal(user.name)}, ${literal(user.email)}, ${hash}, '${role}', ${cohort})`;
    })
    .join(",\n      ");
  const file = literal(`https://${practiceBlobHost}/practice/sample.pdf`);
  const admin = literal(practiceAccounts.ADMIN.id);
  const faculty = literal(practiceAccounts.FACULTY.id);
  cluster.sql(`
    INSERT INTO cohorts(id, name, recruitment_status, recruitment_start_date, recruitment_end_date) VALUES
      (${literal(cohortA)}, '실습 1기', 'OPEN', now() - interval '1 day', now() + interval '30 day'),
      (${literal(cohortB)}, '실습 2기', 'CLOSED', NULL, NULL);
    INSERT INTO users(id, name, email, password_hash, role, cohort_id) VALUES
      ${accounts};
    INSERT INTO notices(title, content, status, author_id) VALUES
      ('합성 공지: 겨울합숙 실습 안내', '실습용 **합성** 공지입니다.', 'PUBLISHED', ${admin});
    INSERT INTO faculty(name, category, current_position) VALUES
      ('합성 교수', 'CLASSICS', '실습용 가상 소속');
    INSERT INTO alumni_stories(name, quote, content, is_featured) VALUES
      ('합성 수료생', '실습용 인용 문구', '실습용 합성 이야기입니다.', true);
    INSERT INTO galleries(title, description) VALUES ('합성 갤러리', '사진 없는 실습용 앨범');
    INSERT INTO press_articles(title, source, url, published_at) VALUES
      ('합성 언론보도', '실습 신문', 'https://press.practice.invalid/article', now());
    INSERT INTO faq_items(question, answer) VALUES ('실습 데이터는 실제 자료인가요?', '아니요. 모두 합성 값입니다.');
    INSERT INTO faq_contact(cohort_name, contact_name, contact_phone) VALUES ('실습 1기', '합성 담당자', '000-0000-0000');
    INSERT INTO recruitment_settings(active_cohort_id, recruitment_status, recruitment_start_date, deadline_date, qualification_text, details_markdown) VALUES
      (${literal(cohortA)}, 'OPEN', now() - interval '1 day', now() + interval '30 day', '합성 지원 자격', '합성 모집 안내');
    INSERT INTO class_materials(id, title, file_url, file_name, audience, uploaded_by_id, class_date) VALUES
      (${literal(materialStudent)}, '합성 회원용 강의자료', ${file}, '합성 회원용.pdf', 'STUDENT', ${faculty}, now()),
      (${literal(materialFaculty)}, '합성 교수용 강의자료', ${file}, '합성 교수용.pdf', 'FACULTY', ${faculty}, now());
    INSERT INTO weekly_texts(id, title, body, file_url, file_name, cohort_id, text_type, class_date) VALUES
      (${literal(weeklyOwn)}, '합성 1기 주차 텍스트', '실습 본문', ${file}, '합성 1기.pdf', ${literal(cohortA)}, '고전명작', now()),
      (${literal(weeklyOther)}, '합성 2기 주차 텍스트', '실습 본문', ${file}, '합성 2기.pdf', ${literal(cohortB)}, '고전명작', now());
  `);
}
