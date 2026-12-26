/**
 * 이 브라우저에서 로그아웃한 세션 표식을 다루는 pure helper 모음입니다.
 *
 * JWT 세션은 서버 상태가 없으므로, 로그아웃한 로그인 세션의 식별자를 별도 HttpOnly 쿠키에 남기고
 * 같은 식별자의 JWT 는 인증에 쓰지 않습니다.
 *
 * 범위: 해당 브라우저의 해당 로그인 세션 하나입니다. 다른 기기·브라우저 세션, 만료 시간,
 *   rolling 동작, 모바일 bearer 세션은 바꾸지 않습니다. DB 상태도 쓰지 않습니다.
 *
 * 사용처: src/lib/auth.ts 의 jwt 콜백(거절)과 signOut 이벤트(기록)
 */
import type { JWT } from "next-auth/jwt";

export const SIGNED_OUT_COOKIE = "hra.signed-out";

/** 세션 쿠키의 최대 수명(30일)보다 표식이 먼저 만료되지 않도록 하루를 더합니다. */
export const SIGNED_OUT_MAX_AGE_SECONDS = 31 * 24 * 60 * 60;

/** 쿠키 크기를 제한합니다. 같은 브라우저에서 반복 로그아웃해도 최근 항목만 보관합니다. */
const MAX_ENTRIES = 10;

/**
 * 토큰이 가리키는 로그인 세션의 식별자입니다.
 * `sid` 는 로그인 때 발급합니다. 도입 전에 발급된 토큰은 `sid` 가 없으므로 사용자 id 로 대신하며,
 * 새 로그인은 항상 `sid` 를 가지므로 다시 로그인하는 데에는 영향이 없습니다.
 */
export function signedOutKey(token: JWT): string | null {
  if (typeof token.sid === "string" && token.sid) return token.sid;
  return typeof token.id === "string" && token.id ? `u-${token.id}` : null;
}

/** 기존 표식에 새 식별자를 덧붙인 쿠키 값을 만듭니다. 형식 밖의 입력 값은 버립니다. */
export function appendSignedOut(current: string | undefined, key: string): string {
  const others = (current ?? "")
    .split(".")
    .filter((entry) => /^[A-Za-z0-9-]+$/.test(entry) && entry !== key);
  return [...others, key].slice(-MAX_ENTRIES).join(".");
}

/**
 * 표식 쿠키의 Set-Cookie 헤더 값입니다.
 * next/headers 의 cookies().set 을 쓰면 Next 가 응답의 기존 Set-Cookie 를 다시 직렬화하면서
 * `Max-Age=0` 을 버려 세션 쿠키 삭제가 빈 쿠키 저장으로 바뀌므로, 응답에 직접 덧붙입니다.
 */
export function signedOutSetCookie(value: string, secure: boolean): string {
  return `${SIGNED_OUT_COOKIE}=${value}; Path=/; Max-Age=${SIGNED_OUT_MAX_AGE_SECONDS}; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
}

/** 로그아웃한 세션의 토큰인지 판정합니다. */
export function isSignedOut(current: string | undefined, token: JWT): boolean {
  const key = signedOutKey(token);
  return !!current && !!key && current.split(".").includes(key);
}
