
/**
 * 自验证清单（T4.1 · H1 · Harness Engineering）。
 *
 * 解决的问题：「假完成」——agent 声称任务完成，但产物缺证据（测试红 / 文件不存在 /
 * 占位符残留 / 断言空洞）。点式自评（"我觉得做完了"）系统性偏高，必须以**显式判据 +
 * 机械验证 + fail-closed 判定**替代：清单里任何一条判据不过，整体即「未完成」。
 *
 * 用法（产出/执行前两段式）：
 *  1. **执行前**列出完成判据（`criterion(id, 描述, 验证函数)`）——把「什么叫做完」显式化；
 *  2. **声称完成前**跑 `evaluate()` 并只接受 `passed === true`（`assertDone` 直接抛错）。
 *
 * 内置「假完成探测器」：产物文本含 TODO/TBD/占位/后续补 等未完成标记 → 自动判负
 * （占位符与"已完成"声明在逻辑上互斥，这是可机械检验的矛盾）。
 */
/** 单条判据的验证结果。 */
export interface CriterionResult {
  /** 判据 id（稳定，用于报告与回归对照）。 */
  readonly id: string;
  /** 判据描述（什么叫「做完」）。 */
  readonly desc: string;
  /** 是否通过。 */
  readonly passed: boolean;
  /** 失败原因（passed 时为 undefined）。 */
  readonly reason?: string;
}
