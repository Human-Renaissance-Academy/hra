// @vitest-environment node
/**
 * Vercel 배포 생략 판별 회귀(#665).
 * 실제 임시 Git 저장소로 첫 Preview·얕은 복제·강제 푸시·비교 실패를 재현하며 네트워크는 쓰지 않는다.
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { WEB_RUNTIME_DOCS } from "../../scripts/detect-ci-scope.mjs";
import { decideVercelBuild } from "../../scripts/vercel-ignore-build.mjs";

// 임시 저장소 복제가 여러 번 일어나므로 느린 CI에서도 시간 초과로 실패하지 않게 한다.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let root: string;
let origin: string;
let mainSha: string;

/** 사용자·시스템 Git 설정과 무관하게 실행한다. */
function git(cwd: string, ...args: string[]) {
  return execFileSync(
    "git",
    [
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@example.com",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  ).trim();
}

/** 파일을 쓰고 커밋한 뒤 SHA를 돌려준다. */
function commit(cwd: string, ...paths: string[]) {
  for (const path of paths) {
    const target = join(cwd, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, `${path} ${Math.random()}\n`);
  }
  git(cwd, "add", "-A");
  git(cwd, "commit", "-q", "-m", "test");
  return git(cwd, "rev-parse", "HEAD");
}

/** 원본 저장소에 main에서 갈라진 브랜치를 만든다. */
function branch(name: string, ...commits: string[][]) {
  git(origin, "switch", "-q", "-C", name, mainSha);
  const shas = commits.map((paths) => commit(origin, ...paths));
  git(origin, "switch", "-q", "main");
  return shas;
}

/** Vercel처럼 배포 브랜치만 depth 10으로 복제한다. */
function cloneLikeVercel(name: string) {
  const target = mkdtempSync(join(root, "clone-"));
  git(root, "clone", "-q", "--depth=10", "--branch", name, pathToFileURL(origin).href, target);
  return target;
}

/** 복제본에서 판별한다. repository는 항상 로컬 원본이라 외부에 접속하지 않는다. */
function decide(
  name: string,
  current: string,
  options: { previous?: string; environment?: string; repository?: string } = {},
) {
  return decideVercelBuild({
    env: {
      VERCEL_ENV: options.environment ?? "preview",
      VERCEL_GIT_COMMIT_SHA: current,
      VERCEL_GIT_PREVIOUS_SHA: options.previous ?? "",
    },
    cwd: cloneLikeVercel(name),
    repository: options.repository ?? pathToFileURL(origin).href,
  });
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "hra-vercel-ignore-"));
  origin = join(root, "origin");
  mkdirSync(origin);
  git(origin, "init", "-q", "-b", "main");
  commit(origin, "src/app/page.tsx", "apps/mobile/app.ts", "docs/guide.md");
  mainSha = commit(origin, "package-lock.json");
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("새 브랜치의 첫 Preview", () => {
  it("모바일·문서 전용 브랜치는 직전 배포가 없어도 생략한다", () => {
    const [sha] = branch("mobile-only", [
      "apps/mobile/package.json",
      "apps/mobile/package-lock.json",
    ]);
    assert.equal(decide("mobile-only", sha).skip, true);
    const [docs] = branch("docs-only", ["docs/new.md", "README.md"]);
    assert.equal(decide("docs-only", docs).skip, true);
  });

  it("웹·혼합·공유 계약·루트 lockfile·보안 원장 변경은 빌드한다", () => {
    const cases = [
      ["src/app/page.tsx"],
      ["apps/mobile/app.ts", "src/app/page.tsx"],
      ["packages/contracts/openapi.json"],
      ["apps/mobile/package.json", "package-lock.json"],
      ["apps/mobile/package.json", "security/mobile-dependency-triage.json"],
      ["docs/developer/environment-inventory.md"],
      ["docs/DEPLOYMENT.md"],
      ["vercel.json"],
    ];
    for (const [index, paths] of cases.entries()) {
      const [sha] = branch(`web-${index}`, paths);
      assert.equal(decide(`web-${index}`, sha).skip, false, paths.join());
    }
  });

  it("마지막 커밋이 문서뿐이어도 앞선 커밋의 웹 변경을 놓치지 않는다", () => {
    const [, sha] = branch("web-then-docs", ["src/lib/a.ts"], ["docs/a.md"]);
    assert.equal(decide("web-then-docs", sha).skip, false);
  });

  it("웹 파일을 문서 폴더로 옮긴 변경도 빌드한다", () => {
    git(origin, "switch", "-q", "-C", "rename", mainSha);
    git(origin, "mv", "src/app/page.tsx", "docs/page.md");
    git(origin, "commit", "-q", "-m", "test");
    const sha = git(origin, "rev-parse", "HEAD");
    git(origin, "switch", "-q", "main");
    assert.equal(decide("rename", sha).skip, false);
  });
});

describe("직전 배포가 있는 경우", () => {
  it("직전 배포 이후의 변경만 판단한다", () => {
    const [web, docs, next] = branch("next", ["src/lib/b.ts"], ["docs/b.md"], ["src/lib/c.ts"]);
    assert.equal(decide("next", docs, { previous: web }).skip, true);
    assert.equal(decide("next", next, { previous: web }).skip, false);
  });

  it("강제 푸시로 이력이 끊기면 직전 배포의 파일 상태와 직접 비교한다", () => {
    const [oldMobile] = branch("rebased", ["apps/mobile/old.ts"]);
    git(origin, "tag", "old-mobile", oldMobile);
    const [mobile] = branch("rebased", ["apps/mobile/new.ts"]);
    assert.equal(decide("rebased", mobile, { previous: oldMobile }).skip, true);
    const [oldWeb] = branch("rebased", ["src/lib/d.ts"]);
    git(origin, "tag", "old-web", oldWeb);
    // 웹 변경을 빼고 문서만 남겨도 이전 Preview에는 웹 변경이 있으므로 다시 빌드한다.
    const [docs] = branch("rebased", ["docs/e.md"]);
    assert.equal(decide("rebased", docs, { previous: oldWeb }).skip, false);
    // 직전 배포를 가져올 수 없으면 빌드한다.
    assert.equal(decide("rebased", docs, { previous: "f".repeat(40) }).skip, false);
    assert.equal(decide("rebased", docs, { previous: "--help" }).skip, false);
  });

  it("배포한 웹 변경을 되돌린 커밋은 빌드한다", () => {
    const [web] = branch("reverted", ["src/lib/g.ts"]);
    git(origin, "switch", "-q", "reverted");
    git(origin, "revert", "--no-edit", "HEAD");
    const sha = git(origin, "rev-parse", "HEAD");
    git(origin, "switch", "-q", "main");
    assert.equal(decide("reverted", sha, { previous: web }).skip, false);
  });

  it("Production은 이어지는 이력의 모바일·문서 변경만 생략한다", () => {
    const [first, second] = branch("prod", ["src/lib/e.ts"], ["apps/mobile/e.ts"]);
    const environment = "production";
    assert.equal(decide("prod", second, { previous: first, environment }).skip, true);
    assert.equal(decide("prod", first, { previous: mainSha, environment }).skip, false);
    // 비교 기준이 없거나 끊긴 Production은 main 비교로 대체하지 않는다.
    assert.equal(decide("prod", second, { environment }).skip, false);
    assert.equal(decide("prod", second, { previous: "f".repeat(40), environment }).skip, false);
  });
});

describe("불확실하면 빌드한다", () => {
  it("커밋 누락·형식 오류·같은 커밋 재배포", () => {
    const [sha] = branch("invalid", ["docs/c.md"]);
    for (const current of ["", "main", "--help", sha.slice(0, 7)])
      assert.equal(decide("invalid", current).skip, false, current);
    assert.equal(decide("invalid", sha, { previous: sha }).skip, false);
  });

  it("main 조회 실패와 변경 없는 배포", () => {
    const [sha] = branch("offline", ["docs/d.md"]);
    const repository = pathToFileURL(join(root, "missing")).href;
    assert.equal(decide("offline", sha, { repository }).skip, false);
    assert.equal(decide("main", mainSha).skip, false);
  });

  it("얕은 복제 범위 안에서 공통 조상을 찾지 못하면 빌드한다", () => {
    const shas = branch(
      "deep",
      ...Array.from({ length: 12 }, (_, index) => [`docs/deep-${index}.md`]),
    );
    assert.equal(decide("deep", shas.at(-1) ?? "").skip, false);
  });
});

describe("웹이 실행 중에 읽는 문서", () => {
  it("관리자 문서 화면의 목록과 생략 제외 목록이 같다", () => {
    const page = readFileSync("src/app/(admin)/admin/docs/page.tsx", "utf8");
    // 하위 폴더·한글 이름도 놓치지 않도록 설정 배열의 fileName 값을 형식 제한 없이 모두 읽는다.
    const config = page.slice(page.indexOf("DOCS_CONFIG"), page.indexOf("function readDocFile"));
    const shown = [...config.matchAll(/fileName:\s*"([^"]+)"/g)].map(([, name]) => `docs/${name}`);
    assert.equal(shown.length, [...config.matchAll(/\bid:/g)].length);
    assert.ok(shown.length > 0);
    assert.deepEqual([...new Set(shown)].sort(), [...WEB_RUNTIME_DOCS].sort());
  });
});

describe("Vercel 연결", () => {
  const script = resolve("scripts/vercel-ignore-build.mjs");

  it("vercel.json이 이 스크립트를 실행한다", () => {
    const config = JSON.parse(readFileSync("vercel.json", "utf8"));
    assert.equal(config.ignoreCommand, "node scripts/vercel-ignore-build.mjs");
  });

  it("종료 코드 0은 생략, 1은 빌드이며 경로와 SHA를 출력하지 않는다", () => {
    const [web, docs] = branch("cli", ["src/lib/f.ts"], ["docs/private-name.md"]);
    const run = (current: string, previous: string) =>
      spawnSync(process.execPath, [script], {
        cwd: cloneLikeVercel("cli"),
        encoding: "utf8",
        env: {
          ...process.env,
          VERCEL_ENV: "production",
          VERCEL_GIT_COMMIT_SHA: current,
          VERCEL_GIT_PREVIOUS_SHA: previous,
        },
      });
    const skipped = run(docs, web);
    assert.equal(skipped.status, 0);
    assert.match(skipped.stdout, /^웹 빌드 생략: /);
    assert.equal(skipped.stdout.includes("private-name") || skipped.stdout.includes(docs), false);
    assert.equal(run(web, mainSha).status, 1);
    assert.equal(run("", "").status, 1);
  });
});
