/**
 * Android 에뮬레이터 UI 검증입니다. 같은 runner의 격리 백엔드만 사용합니다.
 * 선행 조건: 웹 production 빌드, prepare-checkout.mjs 적용 후의 debug APK, 부팅된 root 가능 에뮬레이터.
 * 결과는 고정 사례 이름만 출력하며, 실패 시 합성 화면 캡처와 UI 트리를 남깁니다.
 */
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { academicG1Ids } from "../support/academic-g1-fixture.mjs";
import { childProcess, safeEnvironment, stopChild } from "../support/mobile-bearer-runtime.mjs";
import { qaPassword } from "../support/resource-qa-postgres.mjs";
import { resourceQaPdfBytes } from "../support/resource-qa-pdf.mjs";
import { startBackend } from "./backend.mjs";
import {
  adb,
  appFiles,
  containing,
  exists,
  forceStop,
  key,
  label,
  launch,
  screen,
  shell,
  systemAnrs,
  tap,
  tapNode,
  testId,
  type,
  waitFor,
} from "./device.mjs";
import { apiOrigin, applicationId, metroPort, uploadOrigin } from "./targets.mjs";

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const output = process.env.HRA_ANDROID_OUTPUT ?? join(tmpdir(), "hra-android-e2e");
const apk = join(root, "apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk");
const members = {
  member: "member@resource-qa.invalid",
  other: "student-b@academic-g1.invalid",
  pending: "pending@resource-qa.invalid",
};
const pdf = resourceQaPdfBytes();
const pdfName = "hra-qa-synthetic.pdf";
const digest = createHash("sha256").update(pdf).digest("hex");
const results = [];

const check = (condition, name) => {
  if (!condition) throw new Error(`확인 실패: ${name}`);
};
const emailField = (node) =>
  node.class === "android.widget.EditText" && node["content-desc"] === "이메일";
const passwordField = (node) =>
  node.class === "android.widget.EditText" && node["content-desc"] === "비밀번호";
const alertButton = (text) => (node) =>
  node.class === "android.widget.Button" && node.text?.toLowerCase() === text.toLowerCase();

async function flow(name, run) {
  const started = Date.now();
  const seen = systemAnrs.length;
  try {
    await run();
    // 대화상자를 보지 못했더라도 앱 ANR이 기록되면 통과로 보지 않습니다.
    check(
      !adb(["logcat", "-d", "-s", "ActivityManager:E"]).includes(`ANR in ${applicationId}`),
      "앱 ANR 없음",
    );
  } catch (error) {
    results.push(`FAIL ${name}`);
    console.error(`FAIL ${name}: ${error instanceof Error ? error.message : "알 수 없는 오류"}`);
    throw error;
  }
  // 시스템 ANR을 넘긴 사례는 깨끗한 통과와 구분해 남깁니다.
  const verdict = systemAnrs.length > seen ? "PASS_AFTER_SYSTEM_ANR" : "PASS";
  if (verdict !== "PASS") saveScreenshot(`system-anr-${name}.png`);
  results.push(`${verdict} ${name}`);
  console.log(`${verdict} ${name} ${Math.round((Date.now() - started) / 1000)}s`);
}

async function login(cluster, email, password = qaPassword) {
  // 독립 사례 사이에만 로그인 속도 제한 예산을 초기화합니다.
  cluster.sql("TRUNCATE rate_limit_events");
  await tap(emailField, "이메일 입력란", { timeout: 180_000 });
  type(email);
  key(66);
  await delay(500);
  const next = await waitFor(passwordField, "비밀번호 입력란");
  if (next.focused !== "true") await tap(passwordField, "비밀번호 입력란");
  type(password);
  key(66);
}

async function logoutFromProfile() {
  await tap(label("내 정보 탭"), "내 정보 탭");
  await tap(testId("profile-logout-row"), "로그아웃 행", { scroll: true });
  await tap(alertButton("로그아웃"), "로그아웃 확인");
  await waitFor(emailField, "로그아웃 뒤 로그인 화면");
}

const tabNames = ["홈 탭", "일정 탭", "자료 탭", "내 정보 탭"];
const reportNotRun = (name) => {
  results.push(`NOT_RUN ${name}`);
  console.log(`NOT_RUN ${name}`);
};

const bannerRule = "OUTPUT -p tcp -d 10.0.2.2 --dport 3000 -j REJECT";

/** 갱신만 네트워크에서 실패시켜 안내 배너가 있는 상태를 만들고, 끝나면 복구해 배너를 해제합니다. */
async function withSessionNotice(run) {
  shell(`iptables ${bannerRule.replace("OUTPUT", "-I OUTPUT 1")}`);
  try {
    relaunch();
    await waitFor(label("다시 확인"), "세션 안내 배너", { timeout: 120_000 });
    check(!exists(emailField), "네트워크 단절 시 세션 유지");
    await run();
  } finally {
    shell(`iptables -D ${bannerRule}`);
  }
  backend.cluster.sql("TRUNCATE rate_limit_events");
  await tap(label("다시 확인"), "다시 확인");
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline && exists(label("다시 확인"))) await delay(1_000);
  check(!exists(label("다시 확인")), "복구 뒤 배너 해제");
}

/** 같은 화면 구성에서 안내 배너가 없을 때와 있을 때의 탭 배치를 모두 확인합니다. */
async function checkTabLayout(mode, minimum) {
  await checkTabBar(mode, minimum);
  await withSessionNotice(() => checkTabBar(`${mode}-banner`, minimum));
  saveScreenshot(`banner-cleared-${mode}.png`);
  // 차단 중 실패한 조회가 다음 사례에 남지 않도록 다시 시작합니다.
  relaunch();
  await waitFor(containing("자료 접근 시험 계정님"), "복구 뒤 홈", { timeout: 120_000 });
}

/** 탭 버튼이 아이콘과 라벨을 담는 높이(dp) 이상인지 확인하고, 눌러서 화면을 남깁니다. */
async function checkTabBar(suffix, minimum) {
  const density = Number(shell("wm density").match(/(\d+)\s*$/)?.[1]) / 160;
  check(density > 0, "화면 밀도");
  for (const [index, name] of tabNames.entries()) {
    const button = await waitFor(label(name), name, { timeout: 120_000 });
    const [, top, , bottom] = button.bounds.match(/\d+/g).map(Number);
    check(bottom - top >= Math.floor(minimum * density) - 1, `${name} 높이(${suffix})`);
    tapNode(button);
    await delay(1_500);
    await waitFor(
      (node) => label(name)(node) && node.selected === "true",
      `${name} 선택(${suffix})`,
    );
    saveScreenshot(`tab-${suffix}-${index}.png`);
  }
}

function relaunch() {
  // 재시작마다 토큰을 갱신하므로 사례 사이의 속도 제한 예산을 초기화합니다.
  backend.cluster.sql("TRUNCATE rate_limit_events");
  forceStop();
  launch();
}

/** 에뮬레이터 밖으로 나가는 통신은 runner(10.0.2.0/24)만 남기고 거부합니다. */
async function lockNetwork() {
  // 부팅 직후에는 adbd 재시작 명령이 끊길 수 있으므로 root 셸이 확인될 때까지 준비를 기다립니다.
  const deadline = Date.now() + 90_000;
  for (;;) {
    adb(["root"], { allowFailure: true });
    adb(["wait-for-device"]);
    if (shell("id -u", { allowFailure: true }).trim() === "0") break;
    check(Date.now() < deadline, "root 셸 준비");
    await delay(3_000);
  }
  for (const rule of [
    "-A OUTPUT -o lo -j ACCEPT",
    "-A OUTPUT -d 10.0.2.0/24 -j ACCEPT",
    "-A OUTPUT -j REJECT",
  ])
    shell(`iptables ${rule}`);
  for (const rule of ["-A OUTPUT -o lo -j ACCEPT", "-A OUTPUT -j REJECT"])
    shell(`ip6tables ${rule}`);
  const probe = shell("nc -w 3 1.1.1.1 443 </dev/null >/dev/null 2>&1; echo rc=$?");
  check(!probe.includes("rc=0"), "외부 연결 차단");
}

/** Metro를 시작하고 앱이 받을 번들을 미리 만들어 접속 대상을 확인합니다. */
async function startMetro() {
  const metro = childProcess(
    "npx",
    ["--no-install", "expo", "start", "--localhost", "--port", String(metroPort)],
    {
      cwd: join(root, "apps/mobile"),
      env: {
        ...safeEnvironment(),
        CI: "1",
        EXPO_NO_DOTENV: "1",
        EXPO_NO_TELEMETRY: "1",
        EXPO_OFFLINE: "1",
        EXPO_PUBLIC_API_BASE_URL: apiOrigin,
      },
    },
  );
  const origin = `http://127.0.0.1:${metroPort}`;
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline && metro.child.exitCode === null) {
    try {
      const manifest = await (
        await fetch(origin, { headers: { "expo-platform": "android" } })
      ).json();
      const url = new URL(manifest.launchAsset.url);
      url.host = new URL(origin).host;
      url.searchParams.set("lazy", "false");
      const bundle = await (await fetch(url, { signal: AbortSignal.timeout(300_000) })).text();
      check(
        bundle.includes(`${uploadOrigin}/api/blob`) &&
          !bundle.includes("https://vercel.com/api/blob"),
        "업로드 대상 격리",
      );
      check(!bundle.includes("hra-website-theta.vercel.app"), "운영 주소 부재");
      return metro;
    } catch (error) {
      if (error.message.startsWith("확인 실패")) throw error;
      await delay(1_000);
    }
  }
  throw new Error("Metro 번들을 준비하지 못했습니다.");
}

function saveScreenshot(name) {
  const shot = spawnSync("adb", ["exec-out", "screencap", "-p"], { maxBuffer: 32 * 1024 * 1024 });
  if (shot.status === 0) writeFileSync(join(output, name), shot.stdout);
}

function saveDiagnostics(backend, metro) {
  saveScreenshot("failure.png");
  writeFileSync(
    join(output, "failure-ui.json"),
    JSON.stringify(
      screen().map((node) => ({
        class: node.class,
        text: node.text,
        desc: node["content-desc"],
        id: node["resource-id"],
      })),
      null,
      1,
    ),
  );
  const redact = (value) =>
    value.replace(/hra_(at|rt)_[\w-]+|vercel_blob_[\w+/=-]+|Bearer\s+\S+/g, "[삭제]");
  const logcat = adb(["logcat", "-d", "-t", "3000"], { allowFailure: true })
    .split("\n")
    .filter((line) => /ReactNative|AndroidRuntime|FATAL/.test(line))
    .slice(-200)
    .join("\n");
  writeFileSync(join(output, "failure-logcat.txt"), redact(logcat));
  writeFileSync(
    join(output, "failure-servers.txt"),
    redact(`${backend?.app.output() ?? ""}\n${metro?.output() ?? ""}`).slice(-20_000),
  );
}

let backend, metro;
let failed = false;
mkdirSync(output, { recursive: true });
try {
  backend = await startBackend(root);
  const { cluster } = backend;
  await lockNetwork();
  // debug 앱은 에뮬레이터 이미지에 따라 localhost의 Metro를 찾으므로 runner로 되돌려 연결합니다.
  adb(["reverse", `tcp:${metroPort}`, `tcp:${metroPort}`]);
  metro = await startMetro();
  adb(["install", "-r", apk]);
  for (const scale of [
    "window_animation_scale",
    "transition_animation_scale",
    "animator_duration_scale",
  ])
    shell(`settings put global ${scale} 0`);
  const localPdf = join(output, pdfName);
  writeFileSync(localPdf, pdf);
  adb(["push", localPdf, `/sdcard/Download/${pdfName}`]);
  shell(
    `am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file:///sdcard/Download/${pdfName}`,
  );
  launch();

  await flow("ANDROID_LOGIN_REJECTED", async () => {
    await login(cluster, members.member, "wrong-password");
    await waitFor(containing("이메일 또는 비밀번호가 올바르지 않습니다"), "자격 증명 오류");
    forceStop();
    launch();
  });

  await flow("ANDROID_PENDING_BLOCKED_AND_LOGOUT", async () => {
    await login(cluster, members.pending);
    await waitFor(label("승인 대기 중입니다"), "승인 대기 화면");
    check(!exists(label("홈 탭")), "PENDING 탭 부재");
    forceStop();
    launch();
    await waitFor(label("승인 대기 중입니다"), "재시작 뒤 승인 대기 유지", { timeout: 120_000 });
    await tap(label("로그아웃"), "승인 대기 로그아웃");
    await waitFor(emailField, "로그인 화면");
  });

  await flow("ANDROID_MEMBER_HOME", async () => {
    await login(cluster, members.member);
    await waitFor(containing("자료 접근 시험 계정님"), "홈 인사말");
    await waitFor(containing("G1 시험 수업"), "홈 다가오는 일정", { scroll: true });
    // 합성 데이터만 보이는 화면입니다. 하단 탭 배치 등을 사람이 확인하도록 남깁니다.
    saveScreenshot("home.png");
    await waitFor(containing("격리 공지"), "홈 최근 공지", { scroll: true });
  });
  await flow("ANDROID_SCHEDULE_TAB", async () => {
    await tap(label("일정 탭"), "일정 탭");
    await waitFor(containing("G1 시험 수업"), "합성 일정", { scroll: true });
  });
  await flow("ANDROID_RESOURCES_TAB", async () => {
    await tap(label("자료 탭"), "자료 탭");
    await waitFor(containing("격리 가이드"), "합성 가이드북");
  });
  await flow("ANDROID_PROFILE_TAB", async () => {
    await tap(label("내 정보 탭"), "내 정보 탭");
    await waitFor(containing("자료 접근 시험 계정"), "프로필 이름");
  });

  // 기본 구성(3버튼 탐색·글꼴 1.0)입니다. 배너가 없을 때와 있을 때를 모두 확인합니다.
  const gestural = "com.android.internal.systemui.navbar.gestural";
  const threeButton = "com.android.internal.systemui.navbar.threebutton";
  const navigationMode = () => shell("settings get secure navigation_mode").trim();
  const selectNavigation = async (overlay) => {
    shell(`cmd overlay enable-exclusive --category ${overlay}`, { allowFailure: true });
    await delay(5_000);
  };
  await selectNavigation(threeButton);
  await flow("ANDROID_TAB_BAR_THREE_BUTTON", async () => {
    check(navigationMode() === "0", "3버튼 탐색");
    relaunch();
    await checkTabLayout("threebutton", 56);
  });

  // 글꼴 배율 1.3에서도 라벨 줄 높이가 늘어난 만큼 탭 바가 높아져야 합니다.
  await flow("ANDROID_TAB_BAR_LARGE_FONT", async () => {
    try {
      shell("settings put system font_scale 1.3");
      await checkTabLayout("font130", 61);
    } finally {
      shell("settings put system font_scale 1.0");
      relaunch();
    }
  });

  if (shell("cmd overlay list", { allowFailure: true }).includes(gestural)) {
    await flow("ANDROID_TAB_BAR_GESTURE_NAV", async () => {
      try {
        await selectNavigation(gestural);
        check(navigationMode() === "2", "제스처 탐색");
        await checkTabLayout("gesture", 56);
      } finally {
        await selectNavigation(threeButton);
        relaunch();
      }
    });
  } else reportNotRun("ANDROID_TAB_BAR_GESTURE_NAV");

  const submissions = () =>
    cluster.sql(`SELECT count(*) FROM assignment_submissions s
    JOIN assignment_targets t ON t.id=s.assignment_target_id WHERE t.assignment_id='${academicG1Ids.active}'`);
  await flow("ANDROID_ASSIGNMENT_PDF_SUBMIT", async () => {
    check(submissions() === "0", "제출 전 상태");
    await tap(label("홈 탭"), "홈 탭");
    await tap(containing("내 과제 목록 열기"), "홈 과제 카드", { scroll: true });
    await tap(containing("G1 제출 수용 과제, "), "과제 카드", { scroll: true });
    await tap(label("제출하기"), "상세의 제출하기", { scroll: true });
    await tap(testId("submit-pick-pdf-button"), "PDF 선택", { scroll: true });
    await delay(3_000);
    if (!exists(containing(pdfName))) {
      await tap(label("Show roots"), "문서 선택기 위치 목록");
      await tap(label("Downloads"), "Downloads 위치");
    }
    await tap(containing(pdfName), "합성 PDF");
    await waitFor(containing(`파일 이름: ${pdfName}`), "선택 파일 확인", { scroll: true });
    // 업로드 중계만 차단해 전송 실패를 만들고, 복구한 뒤 같은 의도로 이어서 제출합니다(#696).
    const uploadRule = "OUTPUT -p tcp -d 10.0.2.2 --dport 3100 -j REJECT";
    shell(`iptables ${uploadRule.replace("OUTPUT", "-I OUTPUT 1")}`);
    try {
      await tap(testId("submit-primary-action-button"), "제출 실행", { scroll: true });
      await waitFor(containing("네트워크 연결을 확인한 후 다시 시도해 주세요"), "전송 실패 안내", {
        scroll: true,
        timeout: 120_000,
      });
      check(submissions() === "0", "전송 실패 뒤 제출 없음");
      saveScreenshot("submission-interrupted.png");
    } finally {
      shell(`iptables -D ${uploadRule}`);
    }
    // 토큰·검증 합산 예산(60초 4회)은 사용자가 기다린 것으로 보고 초기화합니다.
    cluster.sql("TRUNCATE rate_limit_events");
    await tap(testId("submit-primary-action-button"), "이어서 제출", { scroll: true });
    await waitFor(containing("제출이 완료되었습니다"), "제출 완료", { timeout: 120_000 });
    check(submissions() === "1", "서버 제출 1건");
    check(
      cluster.sql(
        `SELECT count(*) FROM assignment_upload_intents i JOIN assignment_targets t ON t.id=i.assignment_target_id WHERE t.assignment_id='${academicG1Ids.active}'`,
      ) === "1",
      "업로드 의도 1건",
    );
    saveScreenshot("submission-done.png");
  });

  // 문서 선택기의 임시 사본과 섞이지 않도록 다운로드 확인은 보호 캐시 디렉터리만 봅니다.
  const cachedPdfs = (directory = "cache/hra-protected") =>
    appFiles(`find ${directory} -type f -name "*.pdf" -exec sha256sum {} +`);
  await flow("ANDROID_PROTECTED_DOWNLOAD", async () => {
    await tap(testId("submit-back-to-detail-button"), "과제 상세로", { scroll: true });
    await tap(containing("내 제출 파일 열기"), "내 제출 파일 열기", { scroll: true });
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline && !cachedPdfs().includes(digest)) await delay(1_000);
    check(cachedPdfs().includes(digest), "보호 캐시 원본 일치");
    await delay(3_000);
    // 뷰어가 없는 이미지에서는 공유 시트가 열립니다. 앱으로 돌아옵니다.
    if (!screen().some((node) => node.package === applicationId)) key(4);
    await waitFor((node) => node.package === applicationId, "앱 복귀");
  });

  await flow("ANDROID_BACKGROUND_RESUME", async () => {
    key(3);
    await delay(5_000);
    launch();
    await waitFor(containing("과제"), "복귀 뒤 화면");
    check(!exists(emailField), "세션 유지");
  });
  await flow("ANDROID_RESTART_SESSION_RESTORE", async () => {
    forceStop();
    launch();
    await waitFor(containing("자료 접근 시험 계정님"), "재시작 뒤 홈", { timeout: 120_000 });
    check(
      !/hra_(at|rt)_[\w-]{10,}/.test(appFiles("cat shared_prefs/*.xml")),
      "토큰 평문 저장 없음",
    );
  });

  await flow("ANDROID_ACCOUNT_SWITCH_ISOLATION", async () => {
    await logoutFromProfile();
    check(!cachedPdfs().includes(".pdf"), "로그아웃 뒤 보호 파일 삭제");
    check(!cachedPdfs("cache").includes(".pdf"), "로그아웃 뒤 캐시의 PDF 삭제");
    await login(cluster, members.other);
    await waitFor(containing("학사 합성 시험 계정님"), "다른 계정 홈");
    await tap(containing("내 과제 목록 열기"), "홈 과제 카드", { scroll: true });
    await waitFor(containing("다른 기수 비공개 안내"), "본인 기수 과제");
    check(!exists(containing("G1 제출 수용 과제")), "이전 계정 과제 비노출");
  });

  await flow("ANDROID_SESSION_REVOKED", async () => {
    cluster.sql(`UPDATE mobile_sessions SET revoked_at=clock_timestamp(),revoke_reason='ADMIN'
      WHERE revoked_at IS NULL`);
    cluster.sql("TRUNCATE rate_limit_events");
    relaunch();
    await waitFor(emailField, "회수된 세션은 로그인 화면", { timeout: 120_000 });
    saveScreenshot("session-revoked.png");
  });

  check(!backend.app.output().includes("QA_G1_NETWORK_BLOCKED:"), "서버 외부 통신 없음");
  results.push("PASS ANDROID_ISOLATION");
  console.log("PASS ANDROID_ISOLATION");
  console.log(shell("iptables -L OUTPUT -v -n"));
} catch (error) {
  failed = true;
  console.error(error instanceof Error ? error.message : "에뮬레이터 검증 실패");
  try {
    saveDiagnostics(backend, metro);
  } catch {
    console.error("진단 자료를 저장하지 못했습니다.");
  }
} finally {
  await stopChild(metro);
  await backend?.close();
}
if (process.env.GITHUB_STEP_SUMMARY)
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    `${results.map((line) => `- ${line}`).join("\n")}\n`,
  );
if (failed) process.exitCode = 1;
