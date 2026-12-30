import type { ReviewFinding } from "./reviewFinding.ts";

/** 审查结果。 */
export interface ReviewReport {
  /** 独立上下文所用端口与主端口的关系，不推断远端模型身份。 */
  readonly reviewer?: 'shared-port' | 'dedicated-port';
  /** 解析时有无效或未纳入展示范围的条目，不可当作完整审查。 */
  readonly partial?: true;
  /** 是否成功完成审查（模型/解析失败为 false）。 */
  readonly ok: boolean;
  /** 结构化发现（解析失败时为空）。 */
  readonly findings: readonly ReviewFinding[];
  /** 原始模型输出（审计/调试用）。 */
  readonly raw: string;
}
