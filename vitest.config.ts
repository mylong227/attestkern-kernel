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
     * 基线（2026-11-08 闭环，243 文件 / 1180 用例，AG-UI/ACP/MCP v2/Windows/RFC3161/策略层判据补齐后复测）：
     * statements/lines 61.09%、branches 73.63%、functions 72.92%——阈值取略低于基线的整数，
     * 避免浮点抖动造成假红。
     */
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.d.ts'],
      reporter: ['text-summary'],
      thresholds: {
        statements: 60,
        lines: 60,
        branches: 73,
        functions: 72,
        // 按目录收紧（2026-11-08 巡检 §6.1，2026-11-08 夜按新基线二次收紧并新增 5 个域）：
        // 实测（lines/functions，Node 24.9 v8 口径——2026-11-21 阈值迁移重校）：
        // core 83.21/87.66、receipts 85.72/86.51、security 88.16/91.62、util 81.39/82.55、
        // evolution 87.39/91.90、capability 82.93/92.50、plugin 51.64/47.54、autonomy 64.18/71.91、
        // contracts 83.54/66.67（Node 24 v8 对接口/声明文件的函数计数口径变化）、protocols 53.85/65.64。
        // 历史口径（Node 22.20 v8）：core 78.31/84.79、receipts 87.36/90.14、plugin 44.37/64.23、contracts 94.23/99.68。
        'src/kernel/core/**/*.ts': { lines: 77, functions: 84 },
        'src/kernel/receipts/**/*.ts': { lines: 84, functions: 85 },
        'src/kernel/security/**/*.ts': { lines: 79, functions: 90 },
        'src/kernel/adapters/sandbox/**/*.ts': { lines: 69, functions: 76 },
        'src/kernel/adapters/model/**/*.ts': { lines: 60, functions: 74 },
        'src/kernel/context/**/*.ts': { lines: 66, functions: 71 },
        'src/kernel/util/**/*.ts': { lines: 76, functions: 81 },
        'src/contracts/**/*.ts': { lines: 82, functions: 65 },
        'src/protocols/**/*.ts': { lines: 28, functions: 51 },
        'src/kernel/**/*.ts': { lines: 59, functions: 70 },
        // 2026-11-08 夜新增：本轮补齐判据的域，地板取实测向下 1–2 个点（只升不降）。
        'src/kernel/evolution/**/*.ts': { lines: 85, functions: 88 },
        'src/kernel/capability/**/*.ts': { lines: 81, functions: 90 },
        'src/kernel/plugin/**/*.ts': { lines: 42, functions: 46 },
        'src/kernel/autonomy/**/*.ts': { lines: 29, functions: 34 },
        'src/kernel/maintenance/**/*.ts': { lines: 83, functions: 98 },
        'src/protocols/mcp/**/*.ts': { lines: 39, functions: 58 },
        // 逐文件地板（2026-11-08 夜第一批：8 个关键文件，取实测向下 2–3 个点）——
        // 目录地板挡不住「单文件整体塌掉但同目录其它文件补分」的退化，热路径文件单独钉住。
        'src/kernel/core/toolCallPairs.ts': { lines: 93, functions: 98 },
        'src/kernel/core/toolExposurePlanner.ts': { lines: 92, functions: 98 },
        'src/kernel/security/serverAuthGuard.ts': { lines: 93, functions: 98 },
        'src/kernel/context/layeredCodeGraph.ts': { lines: 97, functions: 98 },
        'src/kernel/governance/provenanceIssuer.ts': { lines: 94, functions: 98 },
        'src/kernel/plugin/packStaticScanner.ts': { lines: 94, functions: 78 },
        'src/kernel/plugin/privateSkillSource.ts': { lines: 94, functions: 98 },
        'src/kernel/evolution/evolutionKernel.ts': { lines: 94, functions: 98 },
        // 2026-11-08 闭环新增：协议边缘从「零专属判据」升到逐文件地板。
        'src/protocols/acp/acpServer.ts': { lines: 55, functions: 45 },
        'src/protocols/agui/aguiHttpServer.ts': { lines: 70, functions: 75 },
        'src/protocols/mcp/mcpStatelessClient.ts': { lines: 75, functions: 75 },
      },
    },
  },
});
