// 原生后端（FFI 接入真实 agent 循环 #66）：把**语义等价**的工具执行（含审批→沙箱→执行
// 全链）路由到 Rust 内核 in-process，TS 侧 recorder 仍为事件源。内核不可用或内部失败时，
// 调用方（StepRunner）自动回退 JS 路径——fail-closed，绝不静默丢弃工具调用。
// 2026-11-28（PLAN-2026-11-M R10-R12）：fs 三工具已达成**逐字节对等**——差分基座
// `npm run native:parity` 14 条用例（含错误文案、行号脚注、[d]/[f] 行格式、.bak/无变化
// 跳写）全部 PARITY，据此放行；差分用例进入放行 enforce（声明对等的工具行为漂移即红）。
// `write_file` 的会话基线冲突保护由 runTool 写前预检补齐（native 路径无 TS 会话态，用
// 全局账本口径）。`shell`（沙箱后端等价性未定）与 `rollback`（会话侧 CheckpointManager
// 截断语义）仍禁区——StepToolExecutor 显式排除 + 本表不放行，双保险。
// 零新增运行时依赖：底层 NativeKernel 经 Node 内置 require() 加载手写 N-API 插件
// （native/attestkern_napi.node，GNU 工具链编译，无需 MSVC），不引入任何第三方 FFI 库。

import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import type { NativeToolRunner } from '../../contracts/ports/native/nativeToolRunner.ts';
import type { ToolCall } from '../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolResult } from '../../contracts/ports/tool/tool/toolResult.ts';
import { FileContentLedger } from '../adapters/tool/fs/fileContentLedger.ts';
import { ErrorMessage } from '../../foundation/errorMessage.ts';
import { log } from '../util/api/logging.ts';
import type { NativeDecision } from './nativeKernel.ts';
import { NativeKernel } from './nativeKernel.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

export type { NativeToolRunner } from '../../contracts/ports/native/nativeToolRunner.ts';

/**
 * 工具名别名桥（#66、#72）：标准工具集的 JS 名 → Rust 内核出厂内置名。
 *
 * 2026-11-28 起：`read_file` / `list_dir` / `write_file` 三个工具经差分基座逐字节对等
 * （`npm run native:parity` enforce），放行原生接管。表里的每个键 = 已声明对等的工具，
 * 差分矩阵出现 DIFF 即 `native:parity` 红——放行清单与实现被同一道机检钉住。
 */
const TOOL_NAME_ALIASES: Readonly<Record<string, string>> = {
  read_file: 'fs.read_file',
  list_dir: 'fs.list_dir',
  write_file: 'fs.write_file',
};

/** 放行禁区（R14）：native 路径永不接管，与 StepToolExecutor 的显式排除双保险。 */
const NATIVE_FORBIDDEN_TOOLS: ReadonlySet<string> = new Set(['shell', 'rollback']);

/**
 * @beta
 * 原生后端：Rust 内核 in-process 执行工具。
 */
export class NativeBackend implements NativeToolRunner {
  /** 内核是否支持 root.* 方法（旧 .node 不支持：首次探测失败即置 false，永不再试）。 */
  private rootApiSupported = true;

  /**
   * 内容账本解析器（P1-3 审查修复）：**按当前内核根动态取账本**——子代理会把内核根切到
   * worktree，固定一份主根账本会让预检/补记全落错实例。组合根注入 `WorkspaceFileCoordinator
   * .of(root).ledger` 的解析闭包；未注入时记账与预检整体跳过。
   */
  private readonly ledgerFor: ((root: string) => FileContentLedger | undefined) | undefined;

  /**
   * 私有构造：统一经 {@link tryCreate} 装配。
   * @param kernel 已就绪的内核客户端（参数属性，实例字段 `kernel`）
   * @param ledgerFor 账本解析器（组合根注入；缺省时记账与写前预检跳过——测试/无工作区场景）
   */
  private constructor(
    private readonly kernel: NativeKernel,
    ledgerFor?: (root: string) => FileContentLedger | undefined,
  ) {
    this.ledgerFor = ledgerFor;
  }

  /**
   * 尝试创建：内核不可用（.node 未构建/加载失败）或 ping 失败则返 undefined（静默回退 JS）。
   * @param ledgerFor 账本解析器（组合根注入，见 {@link NativeBackend.runTool}）。
   * @returns 就绪的 NativeBackend；内核不可用时 undefined。
   */
  public static tryCreate(
    ledgerFor?: (root: string) => FileContentLedger | undefined,
  ): NativeBackend | undefined {
    const kernel = new NativeKernel();
    if (!kernel.available()) {
      log.warn('native.load_failed', { module: kernel.modulePath(), reason: kernel.failureReason() });
      return undefined;
    }
    try {
      kernel.ping();
    } catch (error) {
      log.warn('native.ping_failed', { reason: error instanceof Error ? error.message : String(error) });
      return undefined;
    }
    return new NativeBackend(kernel, ledgerFor);
  }

  /**
   * 执行前把内核根对齐到期望的工作区根（2026-10-13「内核根跑偏」守门）。
   *
   * 缺陷原委：内核是**进程级全局静态**（OnceLock），进程 cwd 只在首次初始化读一次；serve 切换
   * 工作区只重基 JS 工具，内核根纹丝不动 ⇒ `fs.*` 经原生路径永远落在**启动目录**（真机：工作区
   * 里 `list_dir .` 列回宿主仓库的 tsconfig.json/crates；而内核失败的调用回退 JS 反而正确——
   * 两种输出格式混在同一回合，即用户截图所见）。故每次原生工具执行前先对账：根不一致就
   * `root.set` 纠偏。
   *
   * 容错：旧版 .node 没有 `root.get`/`root.set` 方法（未知方法错误）——记一次告警后置
   * {@link rootApiSupported}＝false 永不再试，保持原生加速与旧版行为逐字节一致（JS 回退仍兜底）。
   * 对账通过后 `runTool` 才会走内核；根对不齐且纠偏失败时抛错 → 调用方回退 JS（fail-closed 落到
   * 正确的根，绝不拿错误根的结果糊弄模型）。
   * @param expected 期望的工作区根（ToolContext.workspaceRoot）。
   * @returns 无返回值。
   */
  public syncWorkspaceRoot(expected: string): void {
    if (!this.rootApiSupported) {
      return;
    }
    try {
      const current = this.kernel.getRoot();
      if (current !== expected) {
        this.kernel.setWorkspaceRoot(expected);
        log.info('native.root.synced', { from: current, to: expected });
      }
    } catch (error) {
      const message = ErrorMessage.of(error);
      // 只有「旧内核没有 root.* 方法」才永久降级；根对齐失败（权限/路径被拒）必须抛错，
      // 让 StepRunner 回退 JS（其根恒正确），绝不能带着**错误内核根**继续执行工具。
      if (/unknown method|method not found|-32601|not implemented|未实现/iu.test(message)) {
        this.rootApiSupported = false;
        log.warn('native.root.unsupported', {
          error: message,
          hint: `旧版 attestkern_napi.node 无 root.* 方法——请从 Rust 消费仓重建并安装对应平台的原生内核`,
        });
        return;
      }
      log.warn('native.root.sync_failed', { expected, error: message });
      throw new AttestError(ErrorCode.INTERNAL_ERROR, `原生内核工作区根对齐失败（回退 JS 执行）：${String(message)}`);
    }
  }

  /**
   * 本后端是否声明对该 JS 工具名具备**语义等价**的执行能力。
   *
   * 2026-11-28 起：按 {@link TOOL_NAME_ALIASES} 放行（fs 三工具经差分基座逐字节对等）；
   * 禁区（shell/rollback）恒 false；未入表工具 false → 调用方回退 JS。
   * @param toolName JS 侧工具名。
   * @returns 入表且非禁区时 true。
   */
  public supports(toolName: string): boolean {
    return !NATIVE_FORBIDDEN_TOOLS.has(toolName) && TOOL_NAME_ALIASES[toolName] !== undefined;
  }

  /** 经 Rust 内核走 审批→沙箱→执行 全链。
   * - 业务拒绝（rejected）：返回 ok:false + 拒绝原因，不抛错（合法结果）。
   * - 内核内部失败（ok:false 且未 rejected）：抛错，交由调用方回退 JS 路径。
   * - 账本（可选注入）：`write_file` 写前全局基线预检（外部改动 ⇒ 拒绝，镜像 TS 写冲突
   *   保护）；读写成功后 observe/remember 补记，让后续 TS 写类工具的冲突检测不失真。
   * @param call 工具调用（名称经别名桥翻译，参数与调用 id 原样透传）。
   * @param owner 会话 id（P1-4 审查修复：账本 observe/remember 必须带 owner——无 owner 的
   *   observe 会降级成 remember 重置语义，清空其他会话基线并推进全局版本，与 TS 读语义背离）。
   *   缺省（差分基座等无会话场景）⇒ 账本操作整体跳过。
   * @returns 工具结果（callId + ok + output/error）。
   */
  public runTool(call: ToolCall, owner?: string): ToolResult {
    // 命名桥：把 JS 标准工具名翻译成内核方言（#72）。内核找不到该名会判未知工具 → 业务拒绝。
    const nativeName = NativeBackend.toNativeToolName(call.name);
    if (call.name === 'write_file') {
      const denied = this.writeStaleGuard(call, owner);
      if (denied !== undefined) return denied;
    }
    const r = this.kernel.toolCall(nativeName, call.arguments, call.id);
    if (!r.ok && !r.rejected) {
      throw new AttestError(ErrorCode.INTERNAL_ERROR, `原生内核执行失败: ${String(r.output)}`);
    }
    this.recordLedger(call, r.ok, owner);
    // R34：失败面分离——error = 失败文案（Rust 侧 error 字段，缺省回落 output 兼容旧 .node），
    // output = 部分输出（shell 超时/截断/非零退出时 TS exitFailure 同款保留）。
    return {
      callId: call.id,
      ok: r.ok,
      output: r.ok ? r.output : (r.error !== undefined && r.output !== '' ? r.output : undefined),
      error: r.ok ? undefined : (r.error ?? r.output),
    };
  }

  /**
   * 写前全局基线预检（native 路径的 TS 写冲突保护等价面）：磁盘现状相对账本全局基线
   * 已被外部改动（shell 重定向/编辑器）时拒绝写入——镜像 `FileContentLedger.conflictMessage`。
   * @param call 写调用（path/content）。
   * @returns 拒绝时返回 ok:false 的 ToolResult；无账本/无基线/文件不存在时 undefined（放行）。
   */
  private writeStaleGuard(call: ToolCall, owner?: string): ToolResult | undefined {
    if (this.ledgerFor === undefined || owner === undefined) return undefined;
    let ledger;
    try {
      // 账本根读取同样可能失败（native 不可用/根未初始化）：预检是**锦上添花**，
      // 失败必须放行而不是把写入挡在异常里（旧实现把 currentRoot() 放在 try 之外）。
      ledger = this.ledgerFor(this.currentRoot());
    } catch {
      return undefined;
    }
    if (ledger === undefined) return undefined;
    let root: string;
    try {
      root = this.kernel.getRoot();
    } catch {
      return undefined;
    }
    const relative = String(call.arguments['path'] ?? '');
    if (relative === '') return undefined;
    const absolute = resolve(root, relative);
    if (!existsSync(absolute)) return undefined;
    let current = '';
    try {
      // P2-6（审查修复）：预检读带上限（TS 写路径 8MiB fail-closed 同口径）——超大文件跳过预检。
      const size = statSync(absolute).size;
      if (size > 8 * 1024 * 1024) return undefined;
      current = readFileSync(absolute, 'utf8');
    } catch {
      return undefined;
    }
    // P2-6（审查修复）：内容与磁盘现状逐字节相同 ⇒ TS 走「无变化」ok——预检不得先拒。
    const content = String(call.arguments['content'] ?? '');
    if (current === content) return undefined;
    if (!ledger.changedSince(absolute, current)) return undefined;
    return {
      callId: call.id,
      ok: false,
      error:
        `${relative} 自上次读取后已被本工具链之外改动（例如 shell 重定向、编辑器或其他会话）。` +
        `为避免覆盖这些改动，本次写入已被拒绝。请先 read_file 重新读取该文件、确认现状后再次写入。`,
    };
  }

  /** 当前内核根（失败时抛错由调用方消化）。 */
  private currentRoot(): string {
    return this.kernel.getRoot();
  }

  /**
   * 放行工具的账本补记：读 ⇒ observe（记录本次看到的内容）；写 ⇒ remember（推进全局基线
   * 到刚写入的内容）。失败只告警不阻断（记账面失效时行为回退到「无账本」，与历史 native 行为一致）。
   * @param call 原始调用。
   * @param ok 执行是否成功。
   */
  private recordLedger(call: ToolCall, ok: boolean, owner?: string): void {
    // P1-4：owner 缺省（差分基座等）⇒ 整体跳过——observe 无 owner 会降级 remember 重置语义。
    if (!ok || owner === undefined || this.ledgerFor === undefined) return;
    const ledger = this.ledgerFor(this.currentRoot());
    if (ledger === undefined) return;
    let root: string;
    try {
      root = this.kernel.getRoot();
    } catch {
      return;
    }
    const relative = String(call.arguments['path'] ?? '');
    if (relative === '') return;
    const absolute = resolve(root, relative);
    try {
      if (call.name === 'write_file') {
        ledger.remember(absolute, String(call.arguments['content'] ?? ''), owner);
      } else if (call.name === 'read_file' && existsSync(absolute)) {
        ledger.observe(absolute, readFileSync(absolute, 'utf8'), owner);
      }
    } catch (error) {
      log.warn('native.ledger.record_failed', { tool: call.name, error: ErrorMessage.of(error) });
    }
  }

  /**
   * 经 Rust 内核批量估算消息 token 数（单次 FFI 往返）。
   * @param messages 消息数组（仅需 content 字段）。
   * @returns 估算的 token 总数。
   */
  public estimateTokens(messages: readonly { content: string }[]): number {
    return this.kernel.estimateTokens(messages);
  }

  /**
   * 经 Rust 内核渲染上下文并估算 token 数（单次 FFI 往返，算子下沉 #C4）。
   * @returns `{ tokens, context }` — 估算 token 数与渲染后的上下文文本。
   */
  public contextRender(): { tokens: number; context: string } {
    return this.kernel.contextRender();
  }

  /**
   * 经 Rust 内核对一次工具调用做审批裁决（不改状态，算子下沉 #C4）。
   * @param name 工具名。
   * @param args 工具参数。
   * @returns 裁决结果（decision: 'allow' | 'deny' | 'ask'）。
   */
  public approvalCheck(name: string, args: Record<string, unknown>): NativeDecision {
    return this.kernel.approvalCheck(name, args);
  }

  /**
   * toNativeToolName — module-level helper moved into NativeBackend.
   * @param {string} name - name
   * @returns {string} - result
   */
  private static toNativeToolName(name: string): string {
    return TOOL_NAME_ALIASES[name] ?? name;
  }
}
