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
    /**
     * 覆盖率门禁（2026-11-08 巡检 §5.1）。
     *
     * 为什么是「地板」而不是目标：内核有大量 OS 适配器（docker/WSL/媒体/浏览器）在 CI 上不可执行，
     * 全局覆盖率天然偏低；把当前实测值固定为地板，保证**只升不降**。关键路径的地板后续按目录收紧。
     * 基线（2026-11-08，212 文件 / 997 用例，RFC3161 验签与形状守卫落地后复测）：
     * statements/lines 57.36%、branches 73.19%、functions 71.51%——阈值取略低于基线的整数，
     * 避免浮点抖动造成假红。
     */
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.d.ts'],
      reporter: ['text-summary'],
      thresholds: {
        statements: 56,
        lines: 56,
        branches: 72,
        functions: 70,
        // 按目录收紧（2026-11-08 巡检 §6.1）：关键域单独设地板，取实测值向下取整 1–2 个点。
        // 实测（statements/functions）：core 78.49/85.01、receipts 87.03/90.15、
        // security 80.56/91.18、sandbox 70.75/80.31、model 61.83/75.09、context 66.24/71.19、
        // util 76.93/81.58、contracts 88.03/99.06、protocols 29.29/52.85。
        'src/kernel/core/**/*.ts': { lines: 77, functions: 84 },
        'src/kernel/receipts/**/*.ts': { lines: 86, functions: 89 },
        'src/kernel/security/**/*.ts': { lines: 79, functions: 90 },
        'src/kernel/adapters/sandbox/**/*.ts': { lines: 69, functions: 79 },
        'src/kernel/adapters/model/**/*.ts': { lines: 60, functions: 74 },
        'src/kernel/context/**/*.ts': { lines: 65, functions: 70 },
        'src/kernel/util/**/*.ts': { lines: 75, functions: 80 },
        'src/contracts/**/*.ts': { lines: 87, functions: 98 },
        'src/protocols/**/*.ts': { lines: 28, functions: 51 },
        'src/kernel/**/*.ts': { lines: 59, functions: 70 },
      },
    },
  },
});
