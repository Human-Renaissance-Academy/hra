import type { Page } from "@playwright/test";

/** 홈의 다른 조작을 검사할 때만 같은 탭에서 강의 안내를 이미 닫은 상태로 시작한다. */
export function prepareHomeAfterLectureDismissal(page: Page) {
  return page.addInitScript(() => {
    if (window.top !== window || location.pathname !== "/") return;
    const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Seoul" }).format(new Date());
    sessionStorage.setItem("hra:monthly-lectures:session", today);
  });
}
