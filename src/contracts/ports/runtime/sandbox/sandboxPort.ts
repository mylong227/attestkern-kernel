import type { SandboxAction } from './sandboxAction.ts';
import type { SandboxDecision } from './sandboxDecision.ts';
import type { IsolationEvidence } from './isolationEvidence.ts';

export type { SandboxAction, SandboxDecision };

/** 沙箱端口：命令/文件访问的统一插口（可换本地/OS级/远程沙箱）。 */
export interface SandboxPort {
  readonly name: string;
  /**
   * 仅由能独立约束/观测扩展写入的受信后端实现。调用前给出允许范围，完成后返回真实写集。
   * 不能使用工具的自报结果充当观测。返回 undefined 代表无法证明。不可占用需 post 才能释放的资源。
   */
  observeExtensionWrites?(call: { readonly sessionId: string; readonly toolName: string; readonly target: string }): {
    readonly candidates: readonly string[];
    /** 每项是本次实际写入的前后 SHA-256，null 表示文件不存在。 */
    observed(): readonly { readonly path: string; readonly before: string | null; readonly after: string | null }[] | undefined;
  } | undefined;
  /** 只读取后端当前的证据快照。不得在诊断或执行时启动探针。 */
  isolationEvidence?(): IsolationEvidence | undefined;
  check(action: SandboxAction): Promise<SandboxDecision>;
  /**
   * 把一条 shell 命令包装成在 OS 沙箱内执行的命令文本（可选）。
   *
   * 只有真正接了执行包装的后端才实现；未实现 = 该 profile 只能裁决、不能隔离，
   * 调用方（CLI）必须 fail-closed，不能把“选了 bwrap”当成已隔离。
   *
   * `cwd` 是「本次命令的可写 bind 基准」：**把它当可写根的后端必须校验它落在构造期
   * `workspaceRoot` 内**（词法 + realpath；越界抛错 fail-closed），忽略 cwd 的后端不受此约束
   * （见 2026-12-12 CR R4/p22-4）。子代理/隔离工作流需要按自己的根执行时，调用方应先
   * `rescope(子根)` 再 `wrapCommand`，而不是把任意目录当可写根传进来。
   * @param command 原始命令文本
   * @param cwd 命令工作目录（沙箱可写 bind 的基准，须在沙箱根内）
   * @returns 包装后的命令文本
   */
  /** 在异步准备结束且实际派发前复核原授权。 */
  assertDispatch?(cwd: string): void;
  wrapCommand?(command: string, cwd: string): string;
  /**
   * 可选：释放 `wrapCommand` 为该次调用产生的临时工件（命令结束后由执行层调用）。
   *
   * 存在的意义：`wrapCommand` 只返回命令文本，本层看不到 spawn/close；不提供释放入口时
   * 临时文件（命令原文 / seatbelt profile）只能等进程退出才删，长驻 serve 下磁盘无界增长
   * （2026-12-12 CR R4/p22-5）。实现须幂等：重复释放、未跟踪的键都只是 no-op。
   * @param command 传给 `wrapCommand` 的原始命令文本
   * @param cwd 传给 `wrapCommand` 的工作目录
   */
  releaseWrappedCommand?(command: string, cwd: string): void;
  /**
   * 可选：把 **argv** 包装成 OS 沙箱内的直接进程启动（不经过 shell）。
   *
   * 为什么需要：带非 ASCII 路径的 Windows 命令若落 `.cmd` 再交给 `cmd.exe`，会受控制台
   * 代码页影响（实测中文用户名路径被读成非法文件名）。直接 argv 启动避开 shell 解析。
   * @param argv 原始 argv（argv[0] 为可执行文件）。
   * @param cwd 工作目录。
   * @returns 实际的 bin/args。
   */
  wrapArgv?(
    argv: readonly string[],
    cwd: string,
  ): { readonly bin: string; readonly args: string[] };
  /**
   * 可选：以新的工作区根重建同一策略的沙箱（子代理 / 隔离工作流用）。
   *
   * 隔离工作区的根与父工作区不同；沿用父沙箱会让「子根写操作」被父根边界裁决
   * （要么越界拒绝、要么放行到父工作区）。无法按根重建的实现不提供本方法，调用方
   * 必须显式决定降级策略，不得静默假装已隔离。
   * @param workspaceRoot 新的工作区根。
   * @returns 绑定新根的沙箱（同策略、同 profile）。
   */
  rescope?(workspaceRoot: string): SandboxPort;
}
