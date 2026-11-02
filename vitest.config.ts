import { defineConfig } from 'vitest/config';

/**
 * 内核测试配置。
 *
 * 这些用例只允许依赖 `src/`（内核自身）与 node 内置模块：不再有应用层 CLI / Web 夹具，
 * 是「删掉 apps 后内核仍能跑」的机检证据（见 `docs/BOUNDARY.md`）。
 */
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    pool: 'forks',
    reporters: ['default'],
  },
});
