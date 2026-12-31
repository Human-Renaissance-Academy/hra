import type { SerializedScheduleEvent } from "@/features/schedule/public/service";

const categories = {
  CLASSICS: "고전 읽기",
  ENGLISH: "영어",
  SPEECH: "스피치 특강",
  SPECIAL_LECTURE: "특강",
  CASE_STUDY: "케이스스터디",
};

export type LectureDay = {
  date: string;
  lectures: {
    time: string;
    title: string;
    cohort?: string;
    sessions: { category: string; topic: string; faculty?: string }[];
  }[];
};

/** 공개 조회의 날짜·세션 순서를 유지하고, 팝업에 필요한 표시 항목만 넘깁니다. */
export function groupLectureDays(events: readonly SerializedScheduleEvent[]): LectureDay[] {
  const days = new Map<string, LectureDay>();
  for (const event of events) {
    if (event.eventType !== "CLASS") continue;
    // 저장된 ISO의 날짜 부분이 이미 한국 달력 날짜입니다. 저녁 수업에 9시간을 더하지 않습니다.
    const date = event.eventDate.slice(0, 10);
    const day = days.get(date) ?? { date, lectures: [] };
    day.lectures.push({
      time: event.eventDate.slice(11, 16),
      title: event.title,
      cohort: event.cohort?.name,
      sessions: event.sessions.map((session) => ({
        category: categories[session.category],
        topic: [session.content, session.subTitle].filter(Boolean).join(" · "),
        faculty: session.faculty?.name,
      })),
    });
    days.set(date, day);
  }
  return Array.from(days.values());
}

/** 월요일부터 일요일까지를 한 주로 묶으며 연말과 월말에도 같은 기준을 적용합니다. */
export function isLectureWeek(date: string, today: string) {
  const monday = new Date(today);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  const delta = Date.parse(date) - monday.getTime();
  return delta >= 0 && delta < 7 * 86400000;
}
