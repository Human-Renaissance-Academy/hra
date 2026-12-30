// #712. 전용 프로젝트의 일회성 Preview 빌드에서만 실행.
import { readFileSync, writeFileSync } from "node:fs";
import { randomUUID, createHash } from "node:crypto";
import { Client } from "@neondatabase/serverless";
import { hashSync } from "bcryptjs";
import {
  installAcademicG1Base,
  academicG1Actors as users,
  academicG1Ids as ids,
  academicG1Migrations,
} from "../tests/support/academic-g1-fixture.mjs";
import { resourceQaPdfBytes } from "../tests/support/resource-qa-pdf.mjs";
const env = {
  ACADEMIC_ENABLED: process.env.ACADEMIC_ENABLED,
  ACADEMIC_ENROLLMENT_WRITES_ENABLED: process.env.ACADEMIC_ENROLLMENT_WRITES_ENABLED,
  ACADEMIC_UPLOADS_ENABLED: process.env.ACADEMIC_UPLOADS_ENABLED,
  ACADEMIC_FACULTY_REVIEW_ENABLED: process.env.ACADEMIC_FACULTY_REVIEW_ENABLED,
  ACADEMIC_ASSIGNMENT_REVIEW_ENABLED: process.env.ACADEMIC_ASSIGNMENT_REVIEW_ENABLED,
  RESOURCE_PRIVATE_BLOB_ENABLED: process.env.RESOURCE_PRIVATE_BLOB_ENABLED,
  ACADEMIC_SUBMISSION_BLOB_HOST: process.env.ACADEMIC_SUBMISSION_BLOB_HOST,
  ACADEMIC_SUBMISSION_READ_WRITE_TOKEN: process.env.ACADEMIC_SUBMISSION_READ_WRITE_TOKEN,
  AUTH_GOOGLE_ID: process.env.AUTH_GOOGLE_ID,
  AUTH_KAKAO_ID: process.env.AUTH_KAKAO_ID,
  AUTH_SECRET: process.env.AUTH_SECRET,
  BLOB_READ_WRITE_TOKEN: process.env.BLOB_READ_WRITE_TOKEN,
  DATABASE_URL: process.env.DATABASE_URL,
  DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
  HRA_QA_PASSWORD: process.env.HRA_QA_PASSWORD,
  HRA_QA_UNTIL: process.env.HRA_QA_UNTIL,
  NEON_PROJECT_ID: process.env.NEON_PROJECT_ID,
  PGDATABASE: process.env.PGDATABASE,
  PGHOST: process.env.PGHOST,
  PGHOST_UNPOOLED: process.env.PGHOST_UNPOOLED,
  RESOURCE_PRIVATE_BLOB_HOST: process.env.RESOURCE_PRIVATE_BLOB_HOST,
  RESOURCE_PRIVATE_READ_WRITE_TOKEN: process.env.RESOURCE_PRIVATE_READ_WRITE_TOKEN,
  VERCEL: process.env.VERCEL,
  VERCEL_ENV: process.env.VERCEL_ENV,
  VERCEL_PROJECT_ID: process.env.VERCEL_PROJECT_ID,
};
if (
  env.ACADEMIC_ENABLED !== "true" ||
  env.ACADEMIC_ENROLLMENT_WRITES_ENABLED !== "true" ||
  env.ACADEMIC_UPLOADS_ENABLED !== "true" ||
  env.ACADEMIC_FACULTY_REVIEW_ENABLED !== "true" ||
  env.ACADEMIC_ASSIGNMENT_REVIEW_ENABLED !== "true" ||
  env.RESOURCE_PRIVATE_BLOB_ENABLED !== "true" ||
  env.VERCEL_ENV !== "preview" ||
  !env.VERCEL_PROJECT_ID ||
  !(+env.HRA_QA_UNTIL > Date.now() && +env.HRA_QA_UNTIL < Date.now() + 7 * 3600000) ||
  !env.DATABASE_URL_UNPOOLED ||
  !env.HRA_QA_PASSWORD ||
  !env.AUTH_SECRET ||
  !env.NEON_PROJECT_ID ||
  !env.ACADEMIC_SUBMISSION_READ_WRITE_TOKEN ||
  !env.RESOURCE_PRIVATE_READ_WRITE_TOKEN ||
  env.AUTH_KAKAO_ID ||
  env.AUTH_GOOGLE_ID ||
  env.BLOB_READ_WRITE_TOKEN
)
  throw Error("QA environment mismatch");
const pool = new URL(env.DATABASE_URL);
const direct = new URL(env.DATABASE_URL_UNPOOLED);
const stores = [
  env.RESOURCE_PRIVATE_READ_WRITE_TOKEN,
  env.ACADEMIC_SUBMISSION_READ_WRITE_TOKEN,
].map((token) => /^vercel_blob_rw_([A-Za-z0-9]+)_/.exec(token)?.[1]);
const identity = createHash("sha256")
  .update([env.VERCEL_PROJECT_ID, env.NEON_PROJECT_ID, ...stores].join("|"))
  .digest("hex");
if (
  identity !== "b02bcf686041a00c405dd00675f8026fcf2b0666d0ac4cf2193f5c521fe67aa4" ||
  !direct.hostname.endsWith(".neon.tech") ||
  !direct.hostname.startsWith("ep-") ||
  pool.hostname.replace("-pooler.", ".") !== direct.hostname ||
  pool.username !== direct.username ||
  pool.pathname !== direct.pathname ||
  pool.password !== direct.password ||
  direct.hostname !== env.PGHOST_UNPOOLED ||
  pool.hostname !== env.PGHOST ||
  direct.pathname !== "/" + env.PGDATABASE ||
  env.RESOURCE_PRIVATE_BLOB_HOST !== stores[0].toLowerCase() + ".private.blob.vercel-storage.com" ||
  env.ACADEMIC_SUBMISSION_BLOB_HOST !== stores[1].toLowerCase() + ".private.blob.vercel-storage.com"
)
  throw Error("QA resources do not match");
const roles = [
  ["studentA", "20기 학생 가"],
  ["peerA", "20기 학생 나"],
  ["studentB", "21기 학생"],
  ["faculty", "20기 교수"],
  ["second", "21기 교수"],
  ["manager", "학사 운영 담당"],
];
const db = new Client({ connectionString: env.DATABASE_URL_UNPOOLED });
let stage = "connect";
try {
  await db.connect();
  const q = async (sql, params) => db.query(sql, params);
  stage = "empty database check";
  const { rows } = await q("select tablename from pg_tables where schemaname='public'");
  if (rows.some((r) => r.tablename === "hra_qa_712")) {
    const marker = (await q("select project from hra_qa_712")).rows;
    if (marker.length !== 1 || marker[0].project !== env.VERCEL_PROJECT_ID) throw Error();
  } else {
    if (rows.length) throw Error();
    const parts = [];
    installAcademicG1Base({ sql: (s) => parts.push(s) });
    const migrations = [
      ...academicG1Migrations,
      "migrate-academic-staff-assignments.sql",
      "migrate-academic-faculty-reviewers.sql",
      "migrate-academic-assignment-reviews.sql",
    ];
    const unwrap = (s) => s.replace(/^BEGIN;\s*$/gm, "").replace(/^COMMIT;\s*$/gm, "");
    await q("BEGIN");
    stage = "base";
    for (const s of parts) await q(unwrap(s));
    await q(`CREATE TABLE faculty(id uuid primary key,name text not null);
 CREATE TABLE hra_qa_712(project text primary key);
 CREATE TABLE class_logs(id uuid primary key,title text,class_date timestamp,created_at timestamp,author_id uuid,cohort_id uuid);
 CREATE TABLE weekly_texts(id uuid primary key,title text,body text,file_url text,class_date timestamp,created_at timestamp,cohort_id uuid,text_type text);
 CREATE TABLE report_templates(id uuid primary key,title text,category text,slug text,published boolean,"order" integer,created_at timestamp);
 CREATE TABLE markdown_image_assets(id uuid primary key default gen_random_uuid(),url text unique,uploaded_by_id uuid,created_at timestamptz default now(),deleted_at timestamptz);
 ALTER TABLE guidebooks ADD title text, ADD created_at timestamp;
 ALTER TABLE class_materials ALTER id SET DEFAULT gen_random_uuid(), ADD created_at timestamp default now(), ADD updated_at timestamp default now(), ADD class_date timestamp, ADD week_number integer, ADD lecture_title text, ADD uploaded_by_id uuid, ADD "order" integer default 0;
 DELETE FROM class_materials; DELETE FROM guidebooks;
 UPDATE users SET password_hash=NULL;`);
    for (const name of migrations) {
      stage = name;
      const sql = unwrap(readFileSync("scripts/" + name, "utf8"));
      if (/^(BEGIN|COMMIT);/m.test(sql)) throw Error();
      await q(sql);
    }
    stage = "identities";
    users.second = { id: randomUUID() };
    await q(
      "insert into users(id,name,email,role) values($1,'QA','second@test.invalid','FACULTY')",
      [users.second.id],
    );
    for (const [key, label] of roles) {
      await q("update users set email=$1,name=$2,password_hash=$3 where id=$4", [
        key.toLowerCase() + "@hra-712.invalid",
        label,
        hashSync(env.HRA_QA_PASSWORD, 12),
        users[key].id,
      ]);
    }
    const manager = users.manager.id;
    const approver = users.faculty.id;
    stage = "designation";
    await q(
      "select designate_academic_operations_manager($1,$2,$2,$3,$4,NULL,NULL,'IN_PERSON',$5)",
      [randomUUID(), approver, randomUUID(), manager, randomUUID()],
    );
    for (const [cohort, teacher, students, num] of [
      [ids.cohortA, approver, ["studentA", "peerA"], 20],
      [ids.cohortB, users.second.id, ["studentB"], 21],
    ]) {
      stage = "cohort " + num;
      await q("update cohorts set name=$1 where id=$2", [num + "기", cohort]);
      for (const key of students) {
        const id = randomUUID();
        await q("update users set cohort_id=$1 where id=$2", [cohort, users[key].id]);
        await q("insert into academic_students(id,user_id,display_name) values($1,$2,$3)", [
          id,
          users[key].id,
          roles.find((a) => a[0] === key)[1],
        ]);
        await q(
          "insert into cohort_enrollments(student_id,cohort_id,created_by_user_id) values($1,$2,$3)",
          [id, cohort, manager],
        );
      }
      const event = randomUUID(),
        faculty = randomUUID(),
        assignment = randomUUID();
      await q(
        "insert into schedule_events(id,cohort_id,title,event_date,event_type) values($1,$2,$3,now(),'CLASS')",
        [event, cohort, num + "기 QA 수업"],
      );
      await q("insert into faculty values($1,$2)", [faculty, num + "기 교수"]);
      await q("select link_academic_faculty_account($1,$2,$3,$4,$5,NULL,NULL,'IN_PERSON',$6)", [
        randomUUID(),
        manager,
        randomUUID(),
        faculty,
        teacher,
        randomUUID(),
      ]);
      await q("select designate_academic_class_reviewer($1,$2,$3,$4,$5,NULL,NULL,NULL)", [
        randomUUID(),
        manager,
        randomUUID(),
        faculty,
        event,
      ]);
      await q(
        "insert into assignments(id,cohort_id,schedule_event_id,title,due_at,created_by_user_id) values($1,$2,$3,$4,now()+interval '1 day',$5)",
        [assignment, cohort, event, num + "기 실습 과제", manager],
      );
      await q("select publish_academic_assignment($1,$2)", [assignment, manager]);
    }
    await q("insert into hra_qa_712 values($1)", [env.VERCEL_PROJECT_ID]);
    await q("COMMIT");
  }
  console.log("QA schema ready");
} catch (e) {
  console.error("QA failed", stage, String(e.code ?? "unknown").slice(0, 12), e.position ?? "");
  process.exitCode = 1;
} finally {
  await db.end().catch(() => {});
}
if (process.exitCode) process.exit(1);
writeFileSync("public/qa-712.pdf", resourceQaPdfBytes());

// 이 전용 빌드 작업공간에서만 로그인 선택과 Preview 라우팅을 설정합니다.
function replace(path, from, to) {
  const before = readFileSync(path, "utf8");
  if (before.split(from).length !== 2) throw Error("QA source changed " + path);
  writeFileSync(
    path,
    before.replace(from, () =>
      to
        .replaceAll("QA_PROJECT_PIN", env.VERCEL_PROJECT_ID)
        .replaceAll("QA_NEON_PIN", env.NEON_PROJECT_ID),
    ),
  );
}
replace(
  "next.config.ts",
  "const beforeFiles = isRestrictedPreview(process.env.VERCEL, process.env.VERCEL_ENV)",
  "const beforeFiles = process.env.VERCEL_PROJECT_ID !== 'QA_PROJECT_PIN' || process.env.VERCEL_ENV !== 'preview'",
);
replace(
  "src/proxy.ts",
  "const restrictedPreview = isRestrictedPreview(process.env.VERCEL, process.env.VERCEL_ENV);",
  `const restrictedPreview = true;
  const path=request.nextUrl.pathname;
  if(process.env.VERCEL_PROJECT_ID !== "QA_PROJECT_PIN" ||
     !isRestrictedPreview(process.env.VERCEL,process.env.VERCEL_ENV) ||
     process.env.NEON_PROJECT_ID !== "QA_NEON_PIN" || !process.env.AUTH_SECRET || !process.env.DATABASE_URL || !process.env.HRA_QA_PASSWORD ||
     !(Number(process.env.HRA_QA_UNTIL)>Date.now())) return previewUnavailableResponse(request.method);
  if(path==="/")return NextResponse.redirect(new URL("/login",request.url));
  if(path.startsWith("/api/")){
    if(!["/api/auth/","/api/resource-uploads","/api/resources/","/api/academic/"].some(prefix=>path.startsWith(prefix)))return previewUnavailableResponse(request.method);
    return NextResponse.next();
  }`,
);
replace(
  "src/proxy.ts",
  "restrictedPreview && !isSafePreviewMetadata",
  "!['/login','/resources','/member','/mypage','/qa-712.pdf','/system-error'].some(prefix=>request.nextUrl.pathname===prefix || request.nextUrl.pathname.startsWith(prefix+'/')) && !isSafePreviewMetadata",
);
replace("src/proxy.ts", "matcher: [", 'matcher: ["/api/:path*",');
writeFileSync(
  "src/app/(auth)/login/page.tsx",
  'import { auth,signIn,signOut } from "@/lib/auth";\nconst roles=[["studentA","20기 학생 가"],["peerA","20기 학생 나"],["studentB","21기 학생"],["faculty","20기 교수"],["second","21기 교수"],["manager","학사 운영 담당"]] as const;\nfunction check(){\n if(process.env.VERCEL_PROJECT_ID!=="QA_PROJECT_PIN" || process.env.VERCEL_ENV!=="preview" || !(Number(process.env.HRA_QA_UNTIL)>Date.now()) || !process.env.HRA_QA_PASSWORD)throw Error("QA closed");\n}\nasync function enter(form:FormData){\n "use server";\n check();\n const who=roles.find(([id])=>id===form.get("actor"));\n if(!who||await auth()) throw Error("Sign out first");\n await signIn("credentials",{email:who[0].toLowerCase()+"@hra-712.invalid",password:process.env.HRA_QA_PASSWORD,redirectTo:who[0]==="manager"?"/member/academic-operations/feedback":"/resources"});\n}\nasync function leave(){\n "use server";\n check();\n await signOut({redirectTo:"/login"});\n}\nexport const dynamic="force-dynamic";\nexport default async function LoginPage(){\n check();\n const session=await auth();\n return <section className="mx-auto max-w-lg rounded-lg bg-white p-5 text-slate-950">\n <h1 className="text-xl font-bold">HRA · Preview 테스트 로그인</h1>\n <p>합성 계정 전용 · 실제 개인정보 입력 금지</p>\n <a href="/qa-712.pdf" className="underline" download="qa-712.pdf">시나리오용 PDF 다운로드</a>\n {session?<form action={leave}><p>{session.user?.name}</p><button className="p-3 underline">로그아웃</button></form>:\n <form action={enter} className="grid gap-2 py-4">{roles.map(([id,name])=><button key={id} name="actor" value={id} className="rounded bg-blue-800 p-2 text-white">{name} 로그인</button>)}</form>}\n </section>\n}'.replaceAll(
    "QA_PROJECT_PIN",
    env.VERCEL_PROJECT_ID,
  ),
);

// 원격 브라우저가 OS 파일 대화상자를 조작할 수 없을 때도 합성 PDF만 선택 가능.
// 실제 폼의 change부터 업로드, 검증, 최종 제출은 원래 코드를 그대로 사용한다.
replace(
  "src/app/layout.tsx",
  "export default async function RootLayout",
  `import QaPdf from "./qa-pdf";
export default async function RootLayout`,
);
replace("src/app/layout.tsx", "<Toaster />", "<Toaster /><QaPdf />");
writeFileSync(
  "src/app/qa-pdf.tsx",
  `"use client";
import { useState } from "react";
export default function QaPdf(){
 const [status,setStatus]=useState("");
 async function choose(){
   const fields=document.querySelectorAll<HTMLInputElement>('input[type="file"]:enabled');
   if(fields.length!==1){setStatus("파일 입력 한 개를 먼저 열어주세요");return}
   const input=fields[0];
   if(input.files?.length){setStatus("이미 파일이 선택되었습니다");return}
   try{
     const res=await fetch("/qa-712.pdf",{redirect:"error"});
     if(!res.ok || !res.headers.get("content-type")?.startsWith("application/pdf")) throw Error();
     const data=new DataTransfer();
     data.items.add(new File([await res.blob()],"qa-712.pdf",{type:"application/pdf"}));
     if(!input.isConnected || input.disabled || input.files?.length)return;
     input.files=data.files;
     input.dispatchEvent(new Event("change",{bubbles:true}));
     setStatus("파일 선택 이벤트 전달됨 · 폼에서 결과 확인");
   }catch{setStatus("합성 파일 선택 실패")}
 }
 return <aside className="fixed bottom-1 left-1 z-50 bg-white text-sm text-black"><button type="button" onClick={choose} className="border p-2">QA PDF 선택</button><span role="status">{status}</span></aside>
}`,
);
