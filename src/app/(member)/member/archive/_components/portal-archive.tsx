/**
 * 학생·교수의 과거 과제 읽기 전용 목록(검색·내려받기)입니다. 두 화면이 대상만 달리해 함께 씁니다.
 * 권한은 portal-service가 매 요청 확인하며, 화면은 그 결과만 보여 줍니다.
 */
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import {
  ArchiveServiceError,
  isArchivePortalEnabled,
  type ArchiveAudience,
} from "@/features/academics/archive/authorization";
import { UNIT_LABELS, VERSION_LABELS, formatSize } from "@/features/academics/archive/labels";
import { listPortalArchive, portalFilter } from "@/features/academics/archive/portal-service";
import { getRequestSession } from "@/lib/request-session";

const VIEWS = {
  STUDENT: {
    path: "/member/archive",
    file: "/api/academic/archive/mine",
    title: "내 과거 과제",
    intro:
      "학사 운영 책임자가 본인 것으로 확인해 연결한 과거 과제 최종본만 보입니다. 보이지 않는 과제가 있으면 학사 운영 담당자에게 문의해 주세요.",
    empty: "열람할 수 있는 과거 과제가 없습니다.",
  },
  FACULTY: {
    path: "/member/archive/review",
    file: "/api/academic/archive/review",
    title: "담당 과거 과제",
    intro: "학사 운영 책임자가 열람을 허용한 과거 과제만 보입니다.",
    empty: "열람이 허용된 과거 과제가 없습니다.",
  },
} as const;

const control = "w-full min-w-0 rounded border border-[#D9D9D9] bg-white p-2";
const KEYS = ["cohort", "classDate", "field", "title", "version"] as const;

export async function PortalArchive({
  audience,
  searchParams,
}: {
  audience: ArchiveAudience;
  searchParams: Record<string, string | string[] | undefined>;
}) {
  if (!isArchivePortalEnabled(audience)) notFound();
  const view = VIEWS[audience];
  if (!(await getRequestSession())?.user) {
    redirect(`/login?callbackUrl=${encodeURIComponent(view.path)}`);
  }
  const parsed = portalFilter.safeParse(
    Object.fromEntries(Object.entries(searchParams).filter(([, value]) => value !== "")),
  );
  const frame = (children: React.ReactNode) => (
    <section className="mx-auto w-full min-w-0 max-w-4xl space-y-6 px-4 py-12 text-[#1a1a1a]">
      <h1 className="text-3xl font-bold">{view.title}</h1>
      {children}
      <Link href="/mypage" className="inline-block underline">
        마이페이지로 돌아가기
      </Link>
    </section>
  );
  if (!parsed.success) {
    return frame(
      <p role="alert">
        조회 조건이 올바르지 않습니다.{" "}
        <Link href={view.path} className="text-[#2563EB] underline">
          조건 초기화
        </Link>
      </p>,
    );
  }
  const query = parsed.data;
  let result;
  try {
    result = await listPortalArchive(audience, query);
  } catch (error) {
    // 대상이 아닌 계정에는 화면의 존재를 알리지 않습니다.
    if (error instanceof ArchiveServiceError && ["FORBIDDEN", "DISABLED"].includes(error.code)) {
      notFound();
    }
    throw error;
  }
  const filtered = KEYS.some((key) => query[key] !== undefined);
  const href = (page: number) => {
    const next = new URLSearchParams();
    for (const key of KEYS) if (query[key] !== undefined) next.set(key, String(query[key]));
    next.set("page", String(page));
    return `${view.path}?${next}`;
  };

  return frame(
    <>
      <p className="text-[#666666]">{view.intro}</p>
      <form
        method="get"
        action={view.path}
        className="grid gap-3 rounded border border-[#D9D9D9] p-4 sm:grid-cols-3"
      >
        <label className="min-w-0 space-y-1">
          기수
          <select name="cohort" defaultValue={query.cohort ?? ""} className={control}>
            <option value="">전체</option>
            {result.cohorts.map((cohort) => (
              <option key={cohort} value={cohort}>
                {cohort}기
              </option>
            ))}
          </select>
        </label>
        <label className="min-w-0 space-y-1">
          분야
          <select name="field" defaultValue={query.field ?? ""} className={control}>
            <option value="">전체</option>
            {result.fields.map((field) => (
              <option key={field} value={field}>
                {field}
              </option>
            ))}
          </select>
        </label>
        <label className="min-w-0 space-y-1">
          수업일
          <input
            type="date"
            name="classDate"
            defaultValue={query.classDate ?? ""}
            className={control}
          />
        </label>
        <label className="min-w-0 space-y-1">
          과제명
          <input
            type="search"
            name="title"
            maxLength={200}
            defaultValue={query.title ?? ""}
            className={control}
          />
        </label>
        {audience === "FACULTY" && (
          <label className="min-w-0 space-y-1">
            버전
            <select name="version" defaultValue={query.version ?? ""} className={control}>
              <option value="">전체</option>
              <option value="FINAL">{VERSION_LABELS.FINAL}</option>
              <option value="UNKNOWN">{VERSION_LABELS.UNKNOWN}</option>
            </select>
          </label>
        )}
        <div className="flex items-end gap-3">
          <button type="submit" className="rounded bg-[#1a1a1a] px-4 py-2 text-white">
            조회
          </button>
          <Link href={view.path} className="py-2 underline">
            초기화
          </Link>
        </div>
      </form>

      {result.items.length === 0 ? (
        <p>{filtered ? "조건에 맞는 자료가 없습니다." : view.empty}</p>
      ) : (
        <ul aria-label="과거 과제" className="space-y-4">
          {result.items.map((item) => (
            <li
              key={item.id}
              className="space-y-2 rounded-xl border border-[#D9D9D9] p-5 shadow-[var(--shadow-soft)]"
            >
              <h2 className="break-words text-xl font-semibold">
                {item.assignmentTitle || "(과제명 없음)"}
              </h2>
              <p className="break-words text-sm text-[#666666]">
                {[
                  item.cohort === null ? "기수 미확인" : `${item.cohort}기`,
                  item.field || "분야 미확인",
                  `수업일 ${item.classDate ?? "미확인"}`,
                  `제출일 ${item.submittedDate ?? "미확인"}`,
                  item.professor && `담당 ${item.professor}`,
                  UNIT_LABELS[item.unit],
                  VERSION_LABELS[item.versionStatus],
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              <p className="break-all text-sm">
                {item.fileName || "파일 이름 없음"} · {formatSize(item.sizeBytes)}
              </p>
              {item.unavailable ? (
                <p className="text-amber-800">내려받을 수 없습니다: {item.unavailable}</p>
              ) : (
                <a
                  href={`${view.file}/${item.id}/file`}
                  className="inline-block rounded bg-[#1a1a1a] px-4 py-2 text-white"
                  aria-label={`${item.assignmentTitle} 내려받기`}
                >
                  내려받기
                </a>
              )}
            </li>
          ))}
        </ul>
      )}

      {(query.page > 1 || result.hasNext) && (
        <nav aria-label="페이지" className="flex gap-4">
          {query.page > 1 && (
            <Link href={href(query.page - 1)} className="underline">
              이전
            </Link>
          )}
          {result.hasNext && (
            <Link href={href(query.page + 1)} className="underline">
              다음
            </Link>
          )}
        </nav>
      )}
    </>,
  );
}
