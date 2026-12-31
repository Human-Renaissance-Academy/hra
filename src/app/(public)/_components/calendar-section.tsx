/** 공개 홈에서 강의 안내와 달력이 같은 달을 표시하면 한 요청 안에서 조회 결과를 공유합니다. */
import { cache } from "react";
import { getSerializedScheduleEvents } from "@/features/schedule/actions";
import { getKstYearMonth, toKstDateInput } from "@/lib/date-time";
import { CalendarClient } from "./calendar-client";
import { MonthlyLectures } from "./monthly-lectures";
import { groupLectureDays } from "./lecture-days";

const loadMonth = cache(getSerializedScheduleEvents);

export async function CurrentLectures({ now, autoOpen }: { now: Date; autoOpen: boolean }) {
  // 특정 연월로 직접 들어오거나 달력을 넘겨도 안내의 기준은 실제 한국 날짜입니다.
  const { year, month } = getKstYearMonth(now);
  const events = await loadMonth(year, month);
  const today = toKstDateInput(now);
  const days = groupLectureDays(events);
  return <MonthlyLectures key={today} today={today} days={days} autoOpen={autoOpen} />;
}

type CalendarSectionProps = {
  year: number;
  month: number;
};

export async function CalendarSection({ year, month }: CalendarSectionProps) {
  const serialized = await loadMonth(year, month);

  return (
    <section className="py-24 px-4 w-full bg-[#FFFFFF]">
      <div className="max-w-7xl mx-auto w-full">
        {/* 섹션 헤더 */}
        <div className="flex flex-col items-center text-center mb-12">
          <h2
            id="hra-calendar"
            tabIndex={-1}
            className="scroll-mt-24 text-[40px] font-bold text-[#1a1a1a] tracking-tight"
          >
            HRA 일정
          </h2>
          <div className="w-12 h-1 bg-[var(--brand)] mx-auto mt-4 mb-4" />
          <p className="text-lg text-[#666666] mt-0 font-medium">
            매주 토요일 수업과 주요 행사 일정을 확인하세요
          </p>
        </div>

        <CalendarClient events={serialized} year={year} month={month} />
      </div>
    </section>
  );
}
