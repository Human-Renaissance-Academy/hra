/**
 * 교차 플랫폼 QA의 모바일 계정 수명 검증 전용 설정입니다. 기본 E2E(*.e2e.ts)에는 섞이지 않습니다.
 *   node tests/support/qa-cross-run.mjs -- sh -c 'cd apps/mobile && npx --no-install jest -c e2e/qa-cross.jest.config.cjs'
 */
const base = require('../jest.e2e.config.cjs');

module.exports = {
  ...base,
  rootDir: '..',
  testMatch: ['**/qa-cross*.cross.ts'],
  reporters: ['default'],
  globals: { __DEV__: true },
};
