import type { EgressProxyEndpoint } from '../../../../../contracts/ports/runtime/sandbox/egressProxyEndpoint.ts';
import type { ToolContext } from '../../../../../contracts/ports/tool/tool/toolContext.ts';
import type { FairSessionScheduler } from "../../../../util/concurrency/fairSessionScheduler.ts";
import type { FileContentLedger } from "../../fs/fileContentLedger.ts";
import type { BackgroundJobRegistry } from "../backgroundJobRegistry.ts";
import { ShellCommandPolicy } from "../shellCommandPolicy.ts";
import { ShellProcessRunner } from "../shellProcessRunner.ts";

/** shell 工具可选项。 */
export interface ShellToolOptions {
  /** 单条命令默认超时（毫秒），默认 30_000；调用方可经 `timeout_ms` 按次覆盖。 */
  readonly timeoutMs?: number;
  /**
   * 单条命令超时上限（毫秒），默认 600_000（10 分钟）。
   * 调用方传入的 `timeout_ms` 会被钳制到 `[MIN_TIMEOUT_MS, maxTimeoutMs]`——
   * 允许模型为 `tsc` / 全量测试这类长命令申请更多预算，同时防止单次调用把回合挂死。
   */
  readonly maxTimeoutMs?: number;
  /** stdout/stderr 各路上限（字节），默认 1 MiB，超出即终止并报错（防输出风暴）。 */
  readonly maxBufferBytes?: number;
  /** 命令文本长度上限（字符），默认 8192。 */
  readonly maxCommandLength?: number;
  /**
   * 命令裁决器（纵深防御，可选）：返回错误说明即拒绝执行。
   * 与 {@link ShellToolOptions.policy} 并存——本项是**调用方注入**的一次性裁决，
   * `policy` 是结构化的工具层策略。未配置时本工具不额外裁决此处。
   */
  readonly guard?: (command: string, context: ToolContext) => string | undefined;
  /** 工具层命令策略（默认 audit 模式：解析并记录、不阻断；`enforce` 模式命中即拒）。 */
  readonly policy?: ShellCommandPolicy;
  /**
   * 后台作业注册表（P2-⑫，可选）：注入后 `background=true` 可用。
   * 未注入时该参数会返回明确失败（不静默退化成前台执行）。
   */
  readonly jobs?: BackgroundJobRegistry;
  /**
   * 内容账本（S1 陈旧读保护，可选）：命令执行后把「命令文本里提及的已记账文件」失效。
   * 未注入时零行为变更（与改造前逐字一致）。
   */
  readonly ledger?: FileContentLedger | undefined;
  /**
   * 进程执行器（可选）：缺省用真实 `ShellProcessRunner`。
   *
   * **为什么需要这个缝**：`outcome.consoleFallback === true` 这条分支只在 Windows 受限令牌
   * 沙箱下、子进程在 DLL 初始化阶段死掉时才出现（2026-10-07 真实事故），正常环境里**不可达**
   * ⇒ 它上报的「命令实际启动了两次」这条诚实提示无法落判据。注入后即可确定性地验证该上报。
   */
  readonly runner?: Pick<ShellProcessRunner, 'run'>;
  /**
   * OS 沙箱命令包装（可选）：把原始命令文本包成 `bwrap ... /bin/sh -c '<cmd>'` 等。
   * 只在策略/审批按**原始命令**裁决之后应用；未注入 = 不进行 OS 包装（纯策略档）。
   *
   * 装配层传的是「按 `cwd` 解析 wrapper 的函数」而不是绑定实例：子代理的 shell 端口是同一个，
   * 但 `context.workspaceRoot` 是隔离工作树（2026-12-12 CR R4/p09-1）。
   */
  readonly commandWrapper?: ((command: string, cwd: string) => string) | undefined;
  /**
   * 命令结束释放 wrapper 临时工件（可选；与 {@link commandWrapper} 成对注入）。
   *
   * `wrapCommand` 只产出命令文本，本层是唯一知道「命令何时结束」的地方：前台在 `finally`
   * 调用，后台作业在子进程 exit/error 时由注册表回调（2026-12-12 CR R4/p22-5）。
   */
  readonly commandWrapperRelease?: ((wrapped: string) => void) | undefined;
  /**
   * 会话公平的 shell 并发闸门（可选）。注入后前台命令/后台启动在**全局上限**内排队，
   * 且按会话公平分配（一个会话不能塞满队列把别的会话饿死）。
   * 未注入时保持原有「立即执行」语义（测试/嵌入式调用零行为变更）。
   */
  readonly governor?: FairSessionScheduler | undefined;
  /**
   * R2 出口代理端口（可选）：>0 时子进程环境注入 `HTTPS_PROXY/HTTP_PROXY` 指向
   * `127.0.0.1:<port>` 并清空 `NO_PROXY`（经 `ShellChildEnv.withEgressProxy`）。
   * 由组合根在 `mode:'proxy'` 档启动代理后回填；缺省/0 = 行为不变。
   */
  readonly egressProxyPort?: number | (() => number | EgressProxyEndpoint) | undefined;
}
