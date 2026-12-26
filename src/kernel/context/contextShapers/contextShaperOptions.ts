/** 分层削减选项（CTX-01）。 */
import type { TokenEstimator } from '../../../foundation/tokenEstimator.ts';

export interface ContextShaperOptions {
  /** 单条工具结果超过该字符数时做头尾裁剪（默认 24,000）。 */
  readonly maxToolChars?: number;
  /**
   * 单条 user/assistant 消息超过该字符数时做头尾裁剪（默认 48,000）。
   *
   * 为什么需要：只裁工具结果时，一条 1 MB 的粘贴日志/大段用户输入会**恒超窗**，
   * 压缩器也救不回来（它只折叠历史，不裁当前消息）⇒ 上游 400、回合硬崩。
   * 阈值取 ~12k token：足够容纳正常长指令，又不会把窗口吃光。
   */
  readonly maxMessageChars?: number;
  /** 何时开始剪旧工具轮：估算 token / 窗口 token 超过该比例（默认 0.6）。 */
  readonly snipAtRatio?: number;
  /** 至少保留最近多少条工具结果（默认 6）。 */
  readonly keepRecentToolResults?: number;
  /** 上下文窗口 token 数（缺省 128k；剪枝判据按同一 token 口径比较）。 */
  readonly contextWindowTokens?: number;
  /**
   * token 估算器（缺省用共享实例）。
   *
   * 2026-12-12 CR P1-4：剪枝判据必须与全仓记账同口径（CJK 1 字 = 1 token）；
   * 旧实现按「窗口 × 4 = 字符数」比较，纯中文会话的阈值被放大 4 倍，真超窗时判定「未超」。
   */
  readonly tokenEstimator?: TokenEstimator;
  /**
   * 激进模式（默认 false）：为 true 时**额外**剪掉较旧的工具轮。
   *
   * 工具结果的头尾裁剪**不再**受此开关控制（2026-10-21）：裁剪必须对每一条消息
   * 确定性生效，否则「本步只裁最新一条、下一步旧消息恢复全文」会让同一段历史
   * 在请求之间反复改字节——既省不下 token，又从改动点起打断前缀缓存。
   */
  readonly aggressive?: boolean;
}
