/**
 * 失败反思记忆端口（P2 · Reflexion 式经验复用）。
 *
 * 与长期记忆的区别：这里存的是**某次自验证失败的结构化教训**（工具/文件/退出码/摘要），
 * 只用于同一工作区的后续写操作提示，不进入面向用户的事实记忆，也不作为“已验证”证据。
 */

/** 一条失败反思。 */
export interface FailureReflection {
  /** 稳定 id（同内容去重前由存储生成）。 */
  readonly id: string;
  /** 触发失败的工具名。 */
  readonly toolName: string;
  /** 本次改动涉及的工作区相对路径。 */
  readonly targets: readonly string[];
  /** 当时执行的测试命令（可为空串：未跑测试的失败不记录）。 */
  readonly command: string;
  /** 退出码（超时/未执行时为 null）。 */
  readonly exitCode: number | null;
  /** 失败摘要（已裁剪；不是原始全量输出）。 */
  readonly digest: string;
  /** 记录时间（ISO）。 */
  readonly at: string;
}
export type { FailureReflectionPort } from "./failureReflection/failureReflectionPort.ts";
