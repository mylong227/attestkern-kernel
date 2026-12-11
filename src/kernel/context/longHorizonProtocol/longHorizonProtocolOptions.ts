import type { SandboxPort } from '../../../contracts/ports/runtime/sandbox/sandboxPort.ts';
import type { TestCommandRunner } from "../../../contracts/ports/runtime/testCommandRunner.ts";

/** 构造参数。 */
export interface LongHorizonProtocolOptions {
  /** 工作区根：所有状态件只能落在它之下。 */
  readonly workspaceRoot: string;
  /** 任务 slug（必须匹配 `^[a-z0-9][a-z0-9-]{0,63}$`；不合法即 fail-closed）。 */
  readonly slug: string;
  /** 任务标题（缺省由 prompt 派生；只在新建 `features.json` 时写入）。 */
  readonly title?: string | undefined;
  /** 验证命令（缺省不配置；只在新建 `features.json` 时写入）。 */
  readonly verifyCommand?: string | undefined;
  /** 初始功能描述列表（缺省用「完成用户请求」一条）。 */
  readonly seedFeatures?: readonly string[] | undefined;
  /** 验证命令超时（毫秒，缺省 120s）。 */
  readonly verifyTimeoutMs?: number | undefined;
  /** 验证命令输出上限（字节，缺省 64KB）。 */
  readonly verifyMaxOutputBytes?: number | undefined;
  /** 可选的独立沙箱裁决端口。执行由宿主注入的验证执行器负责。 */
  readonly sandbox?: SandboxPort | undefined;
  readonly verificationRunner?: TestCommandRunner | undefined;
  readonly sessionId?: string | undefined;
  /** 可注入时钟（测试用；缺省 `Date.now`）。 */
  readonly now?: (() => number) | undefined;
}
