
/**
 * 测试命令输出的**计数解析器**（2026-10-03 第五轮：补完成闸门的"零测试"漏洞）。
 *
 * ## 为什么需要它
 *
 * 完成闸门的原判据只有 `exitCode !== 0`（见 `turnEndCompletionGate.ts`），而
 * **"测试命令一条都没匹配到"在 Node 里是成功退出**：实测
 * `node --test "dist/tests/unit/__nonexistent__*.test.js"` 输出
 * `# tests 0 / # pass 0 / # fail 0` 且 **exit = 0**。于是"没跑任何测试"会被判成"验证通过"，
 * 正好落进本仓最忌讳的**假完成**形态（外部调研亦证实：假成功占单控制域失败轨迹的 45–48%）。
 * 主流工具刻意区分二者：pytest 把"没收集到测试"单列为 **exit 5**，Jest 需显式
 * `--passWithNoTests` 才允许空跑通过。
 *
 * ## 判据取向（**刻意不做过度 fail-closed**）
 *
 * - 只认**显式的零测试证据**（`# tests 0` / `collected 0 items` / `no tests ran` /
 *   `no test files` / `Tests:  0 total` / `No test files found`）——这是硬证据，必须拦；
 * - **拿不到汇总行**（输出被 `maxOutputBytes` 截断，或命令根本不是测试运行器，如 `tsc --noEmit`）
 *   ⇒ **不拦**。否则会把"日志被截断"与"静态检查天然没有测试计数"误判为失败
 *   ——三处边界里第一条写明闸门是**增强**，不是环境检测器。
 */

/** 识别出的测试运行器种类（决定报告里给哪种计数口径）。 */
export type TestRunnerKind = 'node-test' | 'jest' | 'pytest' | 'vitest' | 'go-test' | 'unknown';
