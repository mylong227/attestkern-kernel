import type { TestRunnerKind } from "./testRunnerKind.ts";

/** 一次解析的结论（全部字段显式回传，不抛异常）。 */
export interface TestCountReport {
  /** 同一段输出含多组或相互冲突的运行器汇总，不能选取其中一组。 */
  readonly ambiguous?: true;
  /** 识别出的运行器（命令特征优先，输出特征兜底）。 */
  readonly runner: TestRunnerKind;
  /** 解析到的用例总数（解析不到为 0，**不等于**"确实零测试"——见 `zeroEvidence`）。 */
  readonly total: number;
  /** 解析到的通过数。 */
  readonly passed: number;
  /** 解析到的失败数。 */
  readonly failed: number;
  /**
   * 是否存在**显式的零测试证据**。
   * `true` ⇒ 完成闸门必须拦截收尾（"零测试 ≠ 通过"）。
   */
  readonly zeroEvidence: boolean;
}
