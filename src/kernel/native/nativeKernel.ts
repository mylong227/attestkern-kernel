// Rust 原生客户端；npm run native:build 从仓内 rust/ 构建对应平台 Node-API 模块。

import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname,join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NativeModule } from "./nativeKernel/nativeModule.ts";
import { NativeKernelUnavailableError } from './nativeKernelUnavailableError.ts';

import type { NativeDecision } from "./nativeKernel/nativeDecision.ts";
export type { NativeDecision } from "./nativeKernel/nativeDecision.ts";
export { NativeKernelUnavailableError };

/**
 * @beta
 * 原生内核客户端：同步 in-process 调用 Rust 内核。
 */
export class NativeKernel {
  /** 解析出的 .node 插件绝对路径（源码位 / dist 位取先存在者，未加载时也是构建指引依据）。 */
  private readonly pluginPath: string;
  /** 已加载的 N-API 插件句柄；未构建或加载失败时为 undefined（available() 返回 false）。 */
  private readonly mod: NativeModule | undefined;
  private readonly loadFailure: string | undefined;

  /** 构造：加载 native/omni_napi.node；失败不抛错，available() 返回 false。 */
  public constructor() {
    // 源码位 src/kernel/native 与产物位 dist/kernel/native 均向上 3 级到包根。
    const here = dirname(fileURLToPath(import.meta.url));
    const platform = `${process.platform}-${process.arch}`;
    const nativeRoot = join(here, '..', '..', '..', 'native');
    const platformPath = join(nativeRoot, platform, 'omni_napi.node');
    const candidates = [platformPath, join(nativeRoot, 'omni_napi.node'),
      join(here, '..', '..', 'native', 'omni_napi.node')];
    this.pluginPath = candidates.find((candidate) => existsSync(candidate)) ?? platformPath;
    let mod: NativeModule | undefined;
    let failure: string | undefined;
    try {
      if (existsSync(this.pluginPath)) {
        const loaded = createRequire(import.meta.url)(this.pluginPath) as unknown;
        mod = loaded as NativeModule;
        if (typeof mod.call !== 'function') {
          mod = undefined;
          failure = '原生模块未导出 call';
        }
      } else {
        failure = `未安装 ${platform} 原生模块`;
      }
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
      mod = undefined;
    }
    this.mod = mod;
    this.loadFailure = failure;
  }

  /**
   * 内核是否可用（.node 已构建且加载成功）。
   * @returns 可用返回 true；否则 false（此时调用 call 系方法将抛 NativeKernelUnavailableError）。
   */
  public available(): boolean {
    return this.mod !== undefined;
  }

  public failureReason(): string | undefined {
    return this.loadFailure;
  }

  /**
   * 插件文件路径（未加载时也是给出构建指引的依据）。
   * @returns 解析出的 omni_napi.node 绝对路径。
   */
  public modulePath(): string {
    return this.pluginPath;
  }

  /**
   * 底层 JSON-RPC 调用（同步；热路径专用）。ok=false 即抛错（fail-closed）。
   * @param method 内核方法名（如 'ping'、'tools.list'）。
   * @param params 方法参数（可选，随 JSON-RPC 请求透传给 Rust 侧）。
   * @returns 内核响应对象（ok=false 时已抛错，不会以失败态返回）。
   */
  public call(method: string, params?: Record<string, unknown>): Record<string, unknown> {
    const parsed = this.rawCall(method, params);
    if (parsed.ok !== true) {
      throw new Error(String(parsed.error ?? `原生内核调用失败`));
    }
    return parsed;
  }

  /**
   * 底层 JSON-RPC（不抛错，原样返回；由调用方判断 ok——工具执行被拒是合法业务结果）。
   * @param method 内核方法名（如 'tool_call'）。
   * @param params 方法参数（可选）。
   * @returns 内核响应原样解析结果（调用方自行读取 ok 字段）。
   */
  private rawCall(method: string, params?: Record<string, unknown>): Record<string, unknown> {
    const mod = this.mod;
    if (mod === undefined) {
      throw new NativeKernelUnavailableError(
        `原生内核未加载（${String(this.pluginPath)}）——请运行 npm run native:build 构建对应平台原生模块`,
      );
    }
    const raw = mod.call(JSON.stringify({ method, params }));
    return JSON.parse(raw) as Record<string, unknown>;
  }

  /**
   * 三方合并（R35 快准收敛）：diff3 下沉到 Rust——合并冲突是合法业务结果（ok=false 不抛错），
   * 形状与 TS TextMergeResult 对齐（{ ok, content | reason, conflicts }）。原生件不可用时由
   * 调用方回退 JS（fail-closed 模式与工具路径一致）。
   * @param base 共同祖先全文。
   * @param ours 我方全文。
   * @param theirs 对方全文。
   * @returns 合并结果（TS TextMergeResult 同形 JSON）。
   */
  public mergeThreeWay(base: string, ours: string, theirs: string): { ok: boolean; content?: string; reason?: string; conflicts: { baseStart: number; baseEnd: number; ours: string; theirs: string }[] } {
    const parsed = this.rawCall('merge.three_way', { base, ours, theirs });
    return {
      ok: parsed.ok === true,
      ...(typeof parsed.content === 'string' ? { content: parsed.content } : {}),
      ...(typeof parsed.reason === 'string' ? { reason: parsed.reason } : {}),
      conflicts: Array.isArray(parsed.conflicts)
        ? (parsed.conflicts as { baseStart: number; baseEnd: number; ours: string; theirs: string }[])
        : [],
    };
  }

  /**
   * ping：验证插件加载与往返。
   * @returns `{ ok, pong, native }` — 插件加载、JSON-RPC 往返与 native 标志三重验证。
   */
  public ping(): { ok: boolean; pong: boolean; native: boolean } {
    return this.call('ping') as { ok: boolean; pong: boolean; native: boolean };
  }

  /**
   * 内核当前生效的 fs 沙箱根（真实读取内核态，非缓存）。
   *
   * 为什么必须有它（2026-10-13「内核根跑偏」）：内核以进程级全局静态存活（OnceLock），进程 cwd
   * 只在首次初始化读一次；宿主切换工作区后内核根不会自己跟上——宿主必须先 `getRoot()` 对账、
   * 对不上再 `setWorkspaceRoot()` 纠偏。
   * @returns 内核当前根（旧版内核无此方法时 `call` 抛错，由调用方容错降级）。
   */
  public getRoot(): string {
    return String(this.call('root.get').root ?? '');
  }

  /**
   * 把内核 fs 白名单根与策略沙箱根切到指定目录（fail-closed：非存在目录内核侧拒绝）。
   * @param root 新工作区根（绝对路径）。
   * @returns 无返回值。
   */
  public setWorkspaceRoot(root: string): void {
    this.call('root.set', { root });
  }

  /**
   * 内核注册的工具元数据（native 含 shell.run，共 7 个）。
   * @returns 工具元描述数组（名称、参数 schema 等）。
   */
  public toolsList(): unknown[] {
    return this.call('tools.list').tools as unknown[];
  }

  /**
   * 提交一条 Submission 并驱动状态机，返回出站 Op。
   * @param submission 待提交的会话输入（用户消息等）。
   * @returns 驱动状态机后产生的出站 Op 数组。
   */
  public sessionSubmit(submission: unknown): unknown[] {
    return this.call('session.submit', { submission }).ops as unknown[];
  }

  /**
   * 取出尚未消费的出站操作。
   * @returns 待消费的出站 Op 数组（取后由调用方负责处理）。
   */
  public sessionOps(): unknown[] {
    return this.call('session.ops').ops as unknown[];
  }

  /**
   * 模型可见上下文与 token 估算。
   * @returns `{ tokens, context }` — 估算 token 数与渲染后的上下文文本。
   */
  public contextRender(): { tokens: number; context: string } {
    const r = this.call('context.render');
    return { tokens: r.tokens as number, context: r.context as string };
  }

  /**
   * 批量估算消息 token 数（对齐 TS `TokenEstimator.estimateMessages`，单次 FFI 往返）。
   *
   * **契约：与 TS 逐位一致**（`tests/unit/nativeTokenEstimator.test.ts` 用富载荷样本钉住）。
   * 记账覆盖每条消息的全文载荷：`content` + `reasoningContent` + `toolCalls`(JSON) +
   * `images`/`files` 的**信封文本**（URL/MIME/名称；二进制载荷不计，理由见 TS 侧
   * `TokenEstimator.accountableText`）。两侧规则必须同步修改，否则「原生开 / 关」会给出
   * 不同的压缩时机。
   *
   * 入参按**结构子集**声明（只承诺读 `content`）：调用方传完整 `ModelMessage` 完全合法，
   * 且额外字段会随 JSON 原样序列化给内核参与记账——故此处无需（也不该）引入跨层类型依赖。
   * @param messages 消息数组（完整消息对象亦可，额外字段参与原生记账）。
   * @returns 估算的 token 总数。
   */
  public estimateTokens(messages: readonly { content: string }[]): number {
    const r = this.call('context.estimate', { messages });
    return r.tokens as number;
  }

  /**
   * 对一次工具调用做审批裁决（不改状态）。
   * @param name 工具名。
   * @param args 工具参数。
   * @returns 裁决结果（decision: 'allow' | 'deny' | 'ask'，与 Rust RuleDecision 对齐）。
   */
  public approvalCheck(name: string, args: Record<string, unknown>): NativeDecision {
    return this.call('approval.check', { name, args }).decision as NativeDecision;
  }

  /**
   * 直接执行一次工具（审批 → 策略沙箱 → OS 沙箱 → 执行 → 记录 全链）。被拒是合法结果。
   * @param name 工具名。
   * @param args 工具参数。
   * @param callId 本次调用唯一标识（内核侧记录与关联用）。
   * @returns `{ ok, output, wrapped, rejected, error?, ops }` — 成败、输出文本（失败时为
   * 部分输出，R34）、是否经 OS 沙箱包装、是否被拒、失败文案（R34 可选，shell 超时/截断/
   * 非零退出与部分输出分面）、产生的出站 Op。
   */
  public toolCall(
    name: string,
    args: Record<string, unknown>,
    callId: string,
  ): { ok: boolean; output: string; wrapped: boolean; rejected: boolean; error?: string; ops: unknown[] } {
    const r = this.rawCall('tool_call', { name, args, callId });
    return {
      ok: r.ok === true,
      output: String(r.output ?? ''),
      wrapped: r.wrapped === true,
      rejected: r.rejected === true,
      ...(typeof r.error === 'string' && r.error !== '' ? { error: r.error } : {}),
      ops: r.ops as unknown[],
    };
  }
}
