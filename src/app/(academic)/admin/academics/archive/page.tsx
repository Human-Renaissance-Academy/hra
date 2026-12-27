/** 지정 승인자가 과거 과제 자료를 기수·수업일·분야·과제명·학생별로 찾는 목록 화면입니다. */
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod/v4";
import { isArchiveEnabled } from "@/features/academics/archive/authorization";
import {
  getArchiveFilterOptions,
  listArchiveItems,
} from "@/features/academics/archive/application-service";
import {
  DUPLICATE_NAME_NOTICE,
  LINK_LABELS,
  UNIT_LABELS,
  VERSION_LABELS,
  formatSize,
  hasDuplicateNames,
  studentLabel,
  unavailableReason,
} from "@/features/academics/archive/labels";

export const metadata: Metadata = { title: "과거 과제 아카이브" };
export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;
const KEYS = ["cohort", "classDate", "field", "title", "version", "link", "student"] as const;

/** 조작되었거나 형식이 다른 값은 조건에서 제외하지 않고 오류로 알립니다. */
const filters = z.object({
  cohort: z.coerce.number().int().min(0).max(999).optional(),
  classDate: z.iso.date().optional(),
  field: z.string().max(200).optional(),
  title: z.string().max(200).optional(),
  version: z.enum(["FINAL", "PREVIOUS", "UNKNOWN"]).optional(),
  link: z.enum(["UNLINKED", "LINKED", "RECHECK"]).optional(),
  student: z.uuid().optional(),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
});

const control = "w-full min-w-0 rounded border border-[#D9D9D9] bg-white p-2";

export default async function ArchivePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // layout과 병렬로 실행되므로 화면에서도 먼저 확인합니다.
  if (!isArchiveEnabled()) notFound();
  const params = await searchParams;
  const parsed = filters.safeParse(
    Object.fromEntries(Object.entries(params).filter(([, value]) => value !== "")),
  );
  if (!parsed.success) {
    return (
      <div className="space-y-3">
        <p role="alert">조회 조건이 올바르지 않습니다.</p>
        <Link href="/admin/academics/archive" className="text-[#2563EB] underline">
          조건 초기화
        </Link>
      </div>
    );
  }
  const query = parsed.data;
  const [options, rows] = await Promise.all([
    getArchiveFilterOptions(),
    listArchiveItems({
      cohort: query.cohort,
      classDate: query.classDate,
      field: query.field,
      title: query.title,
      versionStatus: query.version,
      linkStatus: query.link,
      studentId: query.student,
      // 한 건을 더 읽어 다음 페이지 유무를 확인합니다.
      limit: PAGE_SIZE + 1,
      offset: (query.page - 1) * PAGE_SIZE,
    }),
  ]);
  const items = rows.slice(0, PAGE_SIZE);
  const filtered = KEYS.some((key) => query[key] !== undefined);
  const href = (page: number) => {
    const next = new URLSearchParams();
    for (const key of KEYS) if (query[key] !== undefined) next.set(key, String(query[key]));
    next.set("page", String(page));
    return `/admin/academics/archive?${next}`;
  };
  const student = options.students.find((option) => option.id === query.student);

  return (
    <div className="space-y-6">
      <h1 className="text-3xl font-bold">과거 과제 아카이브</h1>
      <form
        key={JSON.stringify(query)}
        aria-label="자료 검색 조건"
        className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
      >
        <label className="min-w-0 space-y-1">
          <span>기수</span>
          <select name="cohort" defaultValue={query.cohort ?? ""} className={control}>
            <option value="">전체 기수</option>
            {options.cohorts.map((cohort) => (
              <option key={cohort} value={cohort}>
                {cohort}기
              </option>
            ))}
          </select>
        </label>
        <label className="min-w-0 space-y-1">
          <span>수업일</span>
          <input type="date" name="classDate" defaultValue={query.classDate} className={control} />
        </label>
        <label className="min-w-0 space-y-1">
          <span>분야</span>
          <select name="field" defaultValue={query.field ?? ""} className={control}>
            <option value="">전체 분야</option>
            {options.fields.map((field) => (
              <option key={field} value={field}>
                {field}
              </option>
            ))}
          </select>
        </label>
        <label className="min-w-0 space-y-1">
          <span>과제명</span>
          <input name="title" defaultValue={query.title} maxLength={200} className={control} />
        </label>
        <label className="min-w-0 space-y-1">
          <span>버전</span>
          <select name="version" defaultValue={query.version ?? ""} className={control}>
            <option value="">전체 버전</option>
            {Object.entries(VERSION_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="min-w-0 space-y-1">
          <span>연결 상태</span>
          <select name="link" defaultValue={query.link ?? ""} className={control}>
            <option value="">전체 상태</option>
            {Object.entries(LINK_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="min-w-0 space-y-1">
          <span>학생별 이력</span>
          <select name="student" defaultValue={query.student ?? ""} className={control}>
            <option value="">전체(학생 선택 안 함)</option>
            {options.students.map((option) => (
              <option key={option.id} value={option.id}>
                {studentLabel(option.displayName, option.id)}
              </option>
            ))}
          </select>
        </label>
        <div className="flex items-end gap-3">
          <button type="submit" className="rounded bg-[#1a1a1a] px-4 py-2 text-white">
            조회
          </button>
          <Link href="/admin/academics/archive" className="py-2 underline">
            초기화
          </Link>
        </div>
      </form>

      {hasDuplicateNames(options.students) && (
        <p className="text-sm text-amber-800">{DUPLICATE_NAME_NOTICE}</p>
      )}

      {student && (
        <p className="rounded border border-[#D9D9D9] p-3 text-sm">
          <strong>{studentLabel(student.displayName, student.id)}</strong> 학생에게 승인자가 직접
          연결한 자료만 보입니다. 조별 자료는 연결된 본인의 기록일 뿐 조원 전원의 실적이 아닙니다.
        </p>
      )}

      <p aria-live="polite" className="text-sm text-[#666666]">
        {query.page}쪽 · {items.length}건 표시
      </p>
      {items.length === 0 ? (
        <p className="rounded border border-dashed border-[#D9D9D9] p-6 text-center">
          {filtered
            ? "조건에 맞는 자료가 없습니다."
            : "저장된 아카이브 자료가 없습니다. 원본 동기화에서 먼저 미리 보세요."}
        </p>
      ) : (
        <ul aria-label="아카이브 자료" className="space-y-3">
          {items.map((item) => {
            const reason = unavailableReason(item);
            return (
              <li
                key={item.id}
                className="space-y-2 rounded border border-[#D9D9D9] p-4 shadow-[var(--shadow-soft)]"
              >
                <div className="flex flex-wrap gap-2 text-xs">
                  <span className="rounded bg-[#1a1a1a] px-2 py-1 text-white">
                    {VERSION_LABELS[item.versionStatus]}
                  </span>
                  <span className="rounded border border-[#D9D9D9] px-2 py-1">
                    {LINK_LABELS[item.linkStatus]}
                  </span>
                  <span className="rounded border border-[#D9D9D9] px-2 py-1">
                    {UNIT_LABELS[item.unit]}
                    {item.unitConfirmed ? "" : " (미확인)"}
                  </span>
                  {reason && (
                    <span className="rounded border border-amber-600 px-2 py-1 text-amber-800">
                      {reason}
                    </span>
                  )}
                </div>
                <h2 className="break-words text-lg font-bold">
                  <Link href={`/admin/academics/archive/${item.id}`} className="underline">
                    {item.assignmentTitle || "(과제명 없음)"}
                  </Link>
                </h2>
                <p className="break-words text-sm text-[#666666]">
                  {item.cohort === null ? "기수 미확인" : `${item.cohort}기`} · 수업일{" "}
                  {item.classDate ?? "미확인"} · {item.field || "분야 미확인"} · {item.professor}
                  {item.groupLabel && ` · ${item.groupLabel}`} · 제출일{" "}
                  {item.submittedDate ?? "미확인"}
                </p>
                <div className="flex flex-wrap items-center gap-3 text-sm">
                  <span className="min-w-0 break-all">
                    {item.fileName || "파일 이름 없음"}
                    {item.sizeBytes !== null && ` (${formatSize(item.sizeBytes)})`}
                  </span>
                  {!reason && (
                    <a
                      href={`/api/academic/archive/${item.id}/file`}
                      className="shrink-0 text-[#2563EB] underline"
                      aria-label={`${item.fileName || item.assignmentTitle} 내려받기`}
                    >
                      내려받기
                    </a>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <nav aria-label="아카이브 페이지" className="flex gap-6">
        {query.page > 1 && <Link href={href(query.page - 1)}>이전 페이지</Link>}
        {rows.length > PAGE_SIZE && <Link href={href(query.page + 1)}>다음 페이지</Link>}
      </nav>
    </div>
  );
}
