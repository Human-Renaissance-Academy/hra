/**
 * CI의 일회용 체크아웃에만 적용하는 에뮬레이터 검증용 치환입니다. 저장소 원본은 바꾸지 않습니다.
 * - Blob 직접 업로드 주소(고정 상수)를 같은 job의 격리 저장소 중계 주소로 바꿉니다. 그 밖의 전송 코드는 그대로입니다.
 * - 개발 빌드의 LogBox 알림이 하단 탭을 가려 UI 조작을 막지 않도록 끕니다. 치명적 오류 화면은 그대로 표시됩니다.
 * 대상 문자열이 정확히 한 번 나오지 않으면 실패하여, 실제 공급자 주소가 남은 번들로 실행하지 않습니다.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { uploadOrigin } from "./targets.mjs";

if (process.env.CI !== "true") throw new Error("CI의 일회용 체크아웃에서만 실행합니다.");

function replaceOnce(path, search, replacement) {
  const url = new URL(`../../apps/mobile/${path}`, import.meta.url);
  const source = readFileSync(url, "utf8");
  if (source.split(search).length !== 2)
    throw new Error(`치환 대상이 정확히 하나가 아닙니다: ${path}`);
  writeFileSync(url, source.replace(search, replacement));
}

replaceOnce(
  "src/features/submission/blob-upload.ts",
  "'https://vercel.com/api/blob'",
  `'${uploadOrigin}/api/blob'`,
);
replaceOnce(
  "app/_layout.tsx",
  "function Navigation() {",
  "require('react-native').LogBox.ignoreAllLogs();\n\nfunction Navigation() {",
);
console.log("에뮬레이터 검증용 치환을 적용했습니다.");
