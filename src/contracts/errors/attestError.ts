/**
 * 集中错误码目录（#P2，面向成熟 harness 的 error catalog）。
 *
 * 位置口径（2026-11-06，M12 架构收口）：本文件是**契约层**的稳定错误目录——
 * `AttestError` 是所有可分类错误的基类，公开面经 `contracts/index.ts` 与顶层
 * `src/attestError.ts`（兼容再导出）暴露。放在 contracts 里是为了让「错误码」成为
 * 依赖图上的叶子：内核/协议层都向它单向依赖，不再出现 `contracts → 根实现` 的回指。
 *
 * 约定：新增错误码请**追加**到 `ErrorCode`，勿修改既有值（避免破坏上游契约与日志查询）。
 */

/** 稳定错误码（字符串常量）。 */
import { ErrorCode } from './attestError/errorCodeValue.ts';
export { ErrorCode };
import type { ErrorCodeValue } from "./attestError/errorCodeValue.ts";
export type { ErrorCodeValue } from "./attestError/errorCodeValue.ts";

/** 带稳定错误码的基础错误类：所有可分类错误应继承它。 */
export class AttestError extends Error {
  /** 稳定错误码（跨组件可关联、可查询）。 */
  public readonly code: ErrorCodeValue;

  public constructor(code: ErrorCodeValue, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = this.constructor.name;
    this.code = code;
  }
}
