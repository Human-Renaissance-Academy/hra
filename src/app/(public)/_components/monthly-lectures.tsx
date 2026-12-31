"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowRight, CalendarDays, X } from "lucide-react";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { isLectureWeek, type LectureDay } from "./lecture-days";

const sessionKey = "hra:monthly-lectures:session";
const hiddenKey = "hra:monthly-lectures:hidden";
let dismissedInMemory = "";

function alreadyDismissed(today: string) {
  // 저장소 하나가 차단돼도 나머지 저장소에서 오늘의 선택을 확인합니다.
  for (const [area, key] of [
    ["sessionStorage", sessionKey],
    ["localStorage", hiddenKey],
  ] as const) {
    try {
      if (window[area].getItem(key) === today) return true;
    } catch {
      // 사생활 보호 모드에서는 속성을 읽는 것부터 실패할 수 있습니다.
    }
  }
  return dismissedInMemory === today;
}

// 자정을 넘겨 닫더라도 지금 보고 있던 날짜에만 적용합니다.
function rememberDismissal(date: string, hideToday: boolean) {
  try {
    sessionStorage.setItem(sessionKey, date);
  } catch {
    dismissedInMemory = date;
  }
  if (hideToday) {
    try {
      localStorage.setItem(hiddenKey, date);
    } catch {
      // 브라우저가 영구 저장을 허용하지 않으면 이 탭에서만 유지합니다.
    }
  }
}

const dayLabel = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "UTC",
  month: "long",
  day: "numeric",
  weekday: "short",
});

function LectureList({ days, today }: { days: LectureDay[]; today: string }) {
  const first = days.find((day) => day.date >= today);
  const list = useRef<HTMLDivElement>(null);
  const upcoming = useRef<HTMLElement>(null);
  useEffect(() => {
    // 바깥 페이지 위치를 바꾸지 않고 목록만 첫 예정 강의에 맞춥니다.
    if (list.current && upcoming.current) list.current.scrollTop = upcoming.current.offsetTop;
  }, []);

  return (
    <div
      ref={list}
      tabIndex={0}
      role="region"
      aria-label="날짜별 강의"
      className="relative min-h-0 overflow-y-auto overscroll-contain px-5 [overflow-wrap:anywhere] focus-visible:outline-blue-600"
    >
      {days.length === 0 && (
        <p className="py-8 text-center text-slate-600">이번 달에 공개된 강의가 없습니다.</p>
      )}
      {days.map((day) => {
        const past = day.date < today;
        const thisWeek = isLectureWeek(day.date, today);
        return (
          <section
            key={day.date}
            ref={day === first ? upcoming : undefined}
            className={cn(
              "border-t border-slate-200 py-4",
              past ? "text-slate-600" : "text-slate-900",
            )}
          >
            <h3 className="mb-2 flex flex-wrap items-center gap-2 text-base font-bold">
              <time dateTime={day.date}>{dayLabel.format(new Date(day.date))}</time>
              {thisWeek && (
                <span className="rounded-full bg-blue-100 px-2 py-1 text-xs text-blue-800">
                  이번 주
                </span>
              )}
              {past && <span className="text-xs font-medium">지난 강의</span>}
            </h3>
            {day.lectures.map((lecture, i) => (
              <div key={i} className="mt-2">
                <p className="font-semibold">
                  {[lecture.time, lecture.cohort, lecture.title].filter(Boolean).join(" · ")}
                </p>
                <ul className="mt-1 space-y-1.5">
                  {lecture.sessions.map((session, j) => (
                    <li key={j} className="leading-relaxed">
                      <span className={cn("font-medium", !past && "text-blue-800")}>
                        {session.category}
                      </span>
                      {session.topic && " · " + session.topic}
                      {session.faculty && (
                        <span className="text-slate-600"> · {session.faculty} 교수님</span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </section>
        );
      })}
    </div>
  );
}

type Props = { today: string; days: LectureDay[]; autoOpen: boolean };

export function MonthlyLectures({ today, days, autoOpen }: Props) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const goToCalendar = useRef(false);

  useEffect(() => {
    if (!autoOpen || !days.some((day) => day.date >= today) || window.location.hash) return;
    // 서버 HTML은 닫힌 상태로 두고 브라우저의 선택을 확인한 뒤 한 번만 엽니다.
    const frame = requestAnimationFrame(() => {
      if (document.activeElement === document.body && !alreadyDismissed(today)) setOpen(true);
    });
    return () => cancelAnimationFrame(frame);
  }, [autoOpen, days, today]);

  function close(hideToday = false) {
    rememberDismissal(today, hideToday);
    setOpen(false);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) {
          goToCalendar.current = false;
          setOpen(true);
        } else close();
      }}
    >
      <DialogTrigger
        ref={trigger}
        className="inline-flex min-h-12 cursor-pointer items-center gap-2 rounded-full border border-white/70 bg-black/30 px-5 text-base font-semibold text-white hover:bg-black/50 focus-visible:outline-2 focus-visible:outline-offset-4"
      >
        <CalendarDays aria-hidden="true" className="size-5" />
        이번 달 강의
      </DialogTrigger>
      <DialogContent
        showCloseButton={false}
        finalFocus={() => {
          if (!goToCalendar.current) return trigger.current;
          const target = document.getElementById("hra-calendar");
          if (target) requestAnimationFrame(() => target.scrollIntoView({ block: "start" }));
          return target ?? trigger.current;
        }}
        className="top-auto bottom-0 max-h-[80dvh] max-w-full translate-y-0 grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 rounded-t-3xl rounded-b-none bg-white p-0 text-slate-900 shadow-2xl sm:top-1/2 sm:bottom-auto sm:max-w-lg sm:-translate-y-1/2 sm:rounded-2xl motion-reduce:animate-none"
      >
        <div className="flex items-center justify-between gap-2 p-5">
          <div>
            <DialogDescription className="mb-1 font-semibold text-blue-700">
              {today.slice(0, 4)}년 {Number(today.slice(5, 7))}월
            </DialogDescription>
            <DialogTitle className="text-xl font-bold">이번 달 HRA 강의</DialogTitle>
          </div>
          <DialogClose
            aria-label="닫기"
            className="flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full bg-slate-100 hover:bg-slate-200"
          >
            <X className="size-5" aria-hidden="true" />
          </DialogClose>
        </div>
        <LectureList days={days} today={today} />
        <div className="flex flex-wrap items-center justify-between gap-x-2 border-t border-slate-200 px-4 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
          <button
            type="button"
            className="min-h-11 cursor-pointer text-slate-600 hover:underline"
            onClick={() => close(true)}
          >
            오늘 하루 보지 않기
          </button>
          <button
            type="button"
            className="inline-flex min-h-11 cursor-pointer items-center gap-1 rounded-full bg-blue-600 px-3 font-semibold text-white hover:bg-blue-700"
            onClick={() => {
              goToCalendar.current = true;
              close();
            }}
          >
            전체 일정 보기 <ArrowRight aria-hidden="true" className="size-4" />
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
