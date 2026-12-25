// @vitest-environment node
/** 실습 실행기(#660)가 DB를 만들기 전에 대상 지정 인자·배포 환경을 거부하는지 확인합니다. */
import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";

/** 외부 값이 섞이지 않도록 지정한 환경만 전달합니다. */
function run(args: string[], environment: Record<string, string> = {}) {
  return spawnSync(process.execPath, ["scripts/practice.mjs", ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", NODE_ENV: "test", ...environment },
    timeout: 30_000,
  });
}

it.each([["--database-url"], ["postgresql://user@db.example.invalid/hra"]])(
  "접속 대상을 바꾸는 인자를 거부한다: %s",
  (argument) => {
    const result = run([argument]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("--check와 --port");
    expect(result.stdout).toBe("");
  },
);

it("배포 환경에서는 실행하지 않는다", () => {
  const result = run([], { VERCEL: "1" });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("배포 환경");
  expect(result.stdout).toBe("");
});
