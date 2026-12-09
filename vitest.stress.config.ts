import { defineConfig } from 'vitest/config';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * 压力测试配置（M9）：只跑 tests/stress 下的 .stress.ts，不进默认 `npm test`。
 *
 * 为什么单独一套：压力用例的阈值是「数量级护栏」而不是精确断言，运行时间比单元/契约
 * 套件长（默认套件 39s 已接近 verify 的舒适区）。`npm run verify` 会显式跑 `npm run stress`，
 * 所以它们仍是门禁的一部分；只是用独立配置把它们与快速反馈循环分开。
 */
export default defineConfig({
  cacheDir: join(tmpdir(), '.vitest-stress-omniharness-kernel'),
  test: {
    include: ['tests/stress/**/*.stress.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    pool: 'forks',
    // 内存压测需要显式 gc 才能比较堆增长（`global.gc` 由 --expose-gc 暴露）。
    poolOptions: { forks: { execArgv: ['--expose-gc'] } },
    reporters: ['default'],
  },
});
