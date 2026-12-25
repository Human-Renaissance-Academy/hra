/** adb와 uiautomator만 쓰는 최소 UI 조작 도구입니다. 접근성 레이블·testID(resource-id)·표시 문구로 찾습니다. */
import { spawnSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { applicationId } from "./targets.mjs";

/** 명령 출력은 호출자에게만 돌려주며, 입력한 비밀번호가 섞일 수 있어 오류에 인자를 싣지 않습니다. */
export function adb(args, { allowFailure = false } = {}) {
  const result = spawnSync("adb", args, {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    timeout: 120_000,
  });
  if (!allowFailure && (result.status !== 0 || result.error))
    throw new Error(`adb ${args[0]} 실패(${result.status})`);
  return result.stdout ?? "";
}
export const shell = (command, options) => adb(["shell", command], options);

const entities = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&apos;": "'",
  "&#10;": "\n",
};
const decode = (value) => value.replace(/&(amp|lt|gt|quot|apos|#10);/g, (match) => entities[match]);

export function screen() {
  shell("rm -f /sdcard/window.xml", { allowFailure: true });
  shell("uiautomator dump /sdcard/window.xml", { allowFailure: true });
  const xml = shell("cat /sdcard/window.xml", { allowFailure: true });
  return [...xml.matchAll(/<node ([^>]*?)\/?>/g)].map(([, attributes]) => {
    const node = Object.fromEntries(
      [...attributes.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, key, value]) => [key, decode(value)]),
    );
    const [x1, y1, x2, y2] = (node.bounds?.match(/\d+/g) ?? [0, 0, 0, 0]).map(Number);
    return { ...node, x: Math.round((x1 + x2) / 2), y: Math.round((y1 + y2) / 2) };
  });
}

export const label = (value) => (node) => node.text === value || node["content-desc"] === value;
export const containing = (value) => (node) =>
  node.text?.includes(value) || node["content-desc"]?.includes(value);
export const testId = (value) => (node) => node["resource-id"] === value;

/** 조건에 맞는 노드가 나타날 때까지 기다립니다. scroll이면 화면을 위로 밀며 아래 항목을 찾습니다. */
export async function waitFor(match, name, { timeout = 60_000, scroll = false } = {}) {
  const deadline = Date.now() + timeout;
  let attempt = 0;
  while (Date.now() < deadline) {
    const nodes = screen();
    // 앱 오류 화면은 기다려도 사라지지 않으므로 바로 실패시킵니다.
    if (nodes.some(testId(`${applicationId}:id/rn_redbox_stack`)))
      throw new Error(`앱 오류 화면이 표시되었습니다: ${name}`);
    const found = nodes.find(match);
    if (found) return found;
    // 에뮬레이터의 시스템 ANR 대화상자는 앱과 무관하게 화면을 가리므로 대기를 선택합니다.
    const anr = nodes.find(testId("android:id/aerr_wait"));
    if (anr) tapNode(anr);
    if (scroll && attempt++ > 1) shell("input swipe 500 1500 500 800 400");
    await delay(1_000);
  }
  throw new Error(`화면에서 찾지 못했습니다: ${name}`);
}
export const exists = (match) => screen().some(match);
export const tapNode = (node) => shell(`input tap ${node.x} ${node.y}`);
export async function tap(match, name, options) {
  tapNode(await waitFor(match, name, options));
  await delay(700);
}
/** 합성 계정의 ASCII 값만 입력합니다. */
export function type(value) {
  if (!/^[A-Za-z0-9@._-]+$/.test(value)) throw new Error("입력할 수 없는 문자가 있습니다.");
  shell(`input text ${value}`);
}
export const key = (code) => shell(`input keyevent ${code}`);

export function launch() {
  shell(`monkey -p ${applicationId} -c android.intent.category.LAUNCHER 1`);
}
export function forceStop() {
  shell(`am force-stop ${applicationId}`);
}
/** debug APK에서만 가능한 앱 전용 저장소 읽기입니다. 출력 값은 로그에 남기지 않습니다. */
export const appFiles = (command) =>
  shell(`run-as ${applicationId} sh -c '${command}'`, { allowFailure: true });
