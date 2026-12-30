/**
 * 20기 주차별 수업 안내 페이지 (#621)
 *
 * 역할: 가이드북 기반의 주차별 고전명작·경영서·기업실무·과제 준비 안내를 읽기 전용으로 보여줍니다.
 * 사용 위치: /resources/weekly-guide (자료실에서 진입)
 *
 * - 운영자 검수 전에는 게시하지 않으므로 `WEEKLY_GUIDE_ENABLED` 가 정확히 "true"가 아니면 404입니다.
 * - 20기 회원과 교수·관리자만 볼 수 있습니다. DB 쓰기·과제 제출·마감 계산은 하지 않습니다.
 * - 기존 '주차별 텍스트'(회원 작성 자료)와 학사 '과제 제출'과는 별개의 화면입니다.
 */
import { canReadWeeklyGuide } from "@/features/weekly-guide/access";
import { getResourcesOverview } from "@/features/resources/overview/service";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  WEEKLY_GUIDE_COHORT_NAME,
  weeklyGuideEntries,
  type WeeklyGuideEntry,
} from "@/features/weekly-guide/data";
import { requireSharedResourceReader } from "@/lib/resource-access";

export const metadata: Metadata = {
  title: "주차별 수업 안내",
};

export const dynamic = "force-dynamic";

type Props = {
  searchParams: Promise<{ q?: string | string[] }>;
};

const linkClass =
  "rounded-md border border-[#D9D9D9] px-3 py-2 text-sm font-medium text-[#1a1a1a] hover:bg-gray-50";

/** 책자에 적힌 제출 안내입니다. 특정 날짜·시각으로 바꾸지 않습니다. */
const submissionGuides = [
  {
    title: "고전명작",
    body: "수업 전 주 월요일 자정(1차), 수업 주 월요일 자정(2차). 제출 텍스트·발표·토론 준비를 구분합니다.",
    pages: "PDF 17·48쪽",
  },
  {
    title: "기업실무·케이스 스터디",
    body: "수업 주 월요일 자정. 조별 과제와 개인 과제를 구분합니다.",
    pages: "PDF 26·48쪽",
  },
  {
    title: "경영서 리뷰",
    body: "수업 1주 전 월요일 자정. 발표자는 PPT를 준비합니다.",
    pages: "PDF 43쪽",
  },
];

/** 한 주차의 수업 안내 카드 */
function WeekCard({ entry }: { entry: WeeklyGuideEntry }) {
  const subjects = [
    {
      label: "고전명작",
      value: entry.classics,
      note: entry.classicsTeacher ? `담당 ${entry.classicsTeacher}` : null,
    },
    { label: "경영서", value: entry.management ?? "책자에 표기 없음", note: null },
    { label: "기업실무·특별활동", value: entry.practice, note: null },
  ];

  return (
    <li
      id={`week-${entry.week}`}
      className="scroll-mt-20 rounded-2xl border border-[#D9D9D9] bg-white p-4 shadow-[var(--shadow-soft)] sm:p-5"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-lg font-semibold text-[#1a1a1a]">{entry.week}주차</h3>
        <Badge variant="outline" className="border-[#D9D9D9] bg-white text-[#666666]">
          <time dateTime={entry.date}>{entry.date}</time>
        </Badge>
        <span className="ml-auto text-xs text-[#666666]">PDF {entry.pdfPage}쪽</span>
      </div>
      <dl className="mt-3 grid gap-3 md:grid-cols-3">
        {subjects.map((subject) => (
          <div key={subject.label} className="min-w-0">
            <dt className="text-xs font-semibold text-[#2563EB]">{subject.label}</dt>
            <dd className="mt-1 text-sm leading-6 break-words break-keep text-[#1a1a1a]">
              {subject.value}
              {subject.note && <span className="block text-[#666666]">{subject.note}</span>}
            </dd>
          </div>
        ))}
      </dl>
    </li>
  );
}

export default async function WeeklyGuidePage({ searchParams }: Props) {
  // 인가를 먼저 검사해 비로그인·승인 대기 사용자에게는 기능 존재 여부를 드러내지 않습니다.
  const session = await requireSharedResourceReader();
  if (process.env.WEEKLY_GUIDE_ENABLED !== "true") notFound();

  const current = await getResourcesOverview({ userId: session.user.id, role: session.user.role });
  if (
    current.kind !== "ok" ||
    !canReadWeeklyGuide(current.role, current.userCohortId, current.cohorts)
  )
    notFound();

  const { q } = await searchParams;
  const query = typeof q === "string" ? q.trim() : "";
  const needle = query.toLocaleLowerCase("ko-KR");
  const entries = weeklyGuideEntries.filter((entry) =>
    [entry.classics, entry.classicsTeacher, entry.management, entry.practice]
      .join(" ")
      .toLocaleLowerCase("ko-KR")
      .includes(needle),
  );
  const terms = [
    {
      id: "term-2026",
      title: "2026년 1~16주차 (9~12월)",
      items: entries.filter((e) => e.week <= 16),
    },
    {
      id: "term-2027",
      title: "2027년 25~40주차 (3~6월)",
      items: entries.filter((e) => e.week >= 25),
    },
  ];

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6 sm:py-16">
      <Link
        href="/resources"
        className="inline-flex items-center text-sm font-medium text-[#666666] hover:text-[#1a1a1a]"
      >
        <ArrowLeft className="mr-2 size-4" />
        자료실
      </Link>

      <header className="mt-6 space-y-2">
        <h1 className="text-2xl font-bold break-keep text-[#1a1a1a] sm:text-3xl">
          {WEEKLY_GUIDE_COHORT_NAME} 주차별 수업 안내
        </h1>
        <p className="text-sm leading-6 break-keep text-[#666666]">
          {WEEKLY_GUIDE_COHORT_NAME} 가이드북(2026~2027) 기준입니다. 일정과 내용은 바뀔 수 있으니
          최신 공지를 함께 확인해 주세요. 쪽수는 가이드북 PDF 파일의 페이지 번호입니다.
        </p>
      </header>

      <nav aria-label="관련 자료" className="mt-4 flex flex-wrap gap-2">
        <Link href="/resources?category=강의 자료" className={linkClass}>
          강의 자료
        </Link>
        <Link href="/resources?category=주차별 텍스트" className={linkClass}>
          주차별 텍스트
        </Link>
        <Link href="/resources?category=가이드북" className={linkClass}>
          가이드북
        </Link>
      </nav>

      <section aria-labelledby="submission-heading" className="mt-8">
        <h2 id="submission-heading" className="text-lg font-semibold text-[#1a1a1a]">
          과제 준비 안내
        </h2>
        <ul className="mt-3 space-y-2 text-sm leading-6 break-keep text-[#1a1a1a]">
          {submissionGuides.map((guide) => (
            <li key={guide.title}>
              <strong>{guide.title}</strong>: {guide.body}{" "}
              <span className="text-[#666666]">({guide.pages})</span>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-sm leading-6 break-keep text-[#666666]">
          &lsquo;월요일 자정&rsquo;의 정확한 시각과 제출 방법은 담당자 안내를 확인해 주세요. 이
          화면에서는 과제를 제출할 수 없습니다.
        </p>
      </section>

      <form role="search" className="mt-8 flex flex-wrap items-end gap-2">
        <label className="min-w-0 flex-1 text-sm font-medium text-[#1a1a1a]">
          교수명·도서·과제 검색
          <input
            type="search"
            name="q"
            defaultValue={query}
            className="mt-1 block w-full rounded-md border border-[#D9D9D9] px-3 py-2 text-base"
          />
        </label>
        <button
          type="submit"
          className="rounded-md bg-[#1a1a1a] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#333333]"
        >
          검색
        </button>
        {query && (
          <Link href="/resources/weekly-guide" className={linkClass}>
            전체 보기
          </Link>
        )}
      </form>

      {entries.length > 0 ? (
        <nav aria-label="주차 선택" className="mt-4">
          <ul className="flex flex-wrap gap-1.5">
            {entries.map((entry) => (
              <li key={entry.week}>
                <a
                  href={`#week-${entry.week}`}
                  aria-label={`${entry.week}주차`}
                  className="flex size-10 items-center justify-center rounded-md border border-[#D9D9D9] text-sm text-[#1a1a1a] hover:bg-gray-50"
                >
                  {entry.week}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      ) : (
        <p role="status" className="mt-6 text-sm text-[#666666]">
          검색 결과가 없습니다.
        </p>
      )}

      {terms.map((term, index) => (
        <div key={term.id}>
          {/* 두 학기 사이에 미확정 주차를 항상 표시합니다. */}
          {index === 1 && (
            <section
              aria-labelledby="undetermined-heading"
              className="mt-8 rounded-2xl border border-dashed border-[#D9D9D9] bg-gray-50 p-4 sm:p-5"
            >
              <h2 id="undetermined-heading" className="text-lg font-semibold text-[#1a1a1a]">
                17~24주차: 세부 일정 미확정
              </h2>
              <p className="mt-2 text-sm leading-6 break-keep text-[#666666]">
                가이드북에서 날짜와 수업 일정이 확인되지 않습니다. 겨울학습(2027-01-26~2027-02-02,
                7박 8일 · PDF 7쪽)의 세부 시간과 과제는 별도 안내를 기다려 주세요(PDF 58~63쪽).
              </p>
            </section>
          )}
          {term.items.length > 0 && (
            <section aria-labelledby={term.id} className="mt-8">
              <h2 id={term.id} className="mb-3 text-lg font-semibold text-[#1a1a1a]">
                {term.title}
              </h2>
              <ol className="space-y-3">
                {term.items.map((entry) => (
                  <WeekCard key={entry.week} entry={entry} />
                ))}
              </ol>
            </section>
          )}
        </div>
      ))}
    </div>
  );
}
