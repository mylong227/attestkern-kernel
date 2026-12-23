/**
 * 工具级资源域闸（2026-10-28，BLOCKERS §5 收口：给工具声明资源域与锁语义）。
 *
 * ## 解决的真实争抢
 *
 * `BrowserSession` **跨调用复用同一个浏览器**（跨调用冷启太贵）——两个会话并发调
 * `browser_act` / `browser_screenshot` 时共享同一张标签页：A 会话 `navigate(X)` 与
 * B 会话 `screenshot(Y)` 交错执行，B 截到的是 A 的页面。技能激活层的 `exclusive`
 * 互斥只管「同会话同回合的技能规划」，跨**会话**的工具级争抢此前无人管。
 *
 * ## 语义
 *
 * 1. **声明**：工具 → 资源域绑定收在 `ports/tool/toolResourceDomains.ts`（单一来源）；
 * 2. **去重**：同一 domain 出现多条绑定时只取**最严** mode（`write` > `read`）——同一把
 *    键先拿读锁再拿写锁会等自己持有的读锁，是**自死锁**，必须合并成一次获取；
 * 3. **互斥**：同域写锁跨会话串行（`KeyedReadWriteLock`：读读并行/写写互斥/FIFO/写优先）；
 * 4. **有界等待**（2026-12-11）：等待有上限（`DEFAULT_ACQUIRE_TIMEOUT_MS`，可注入），
 *    超时抛 `LockError('timeout')`——机读码 + 可行动文案，绝不无限挂住；
 * 5. **接入点**：门禁**之后**、pre 钩子**之前**——等审批（可能几分钟）绝不持锁；
 * 6. **取消**：等待期响应会话 AbortSignal（LockError('aborted')），锁不泄漏；
 * 7. **开关**：`ATTESTKERN_TOOL_DOMAIN_LOCKS=0` 关闭（返回空释放函数，零行为变更）。
 *
 * 进程级单例由组合根持有（`ResolvedConfig.toolResourceGate`），全会话共享同一张锁表。
 */
import { KeyedReadWriteLock, type LockRelease } from '../../foundation/concurrency/keyedReadWriteLock.ts';
import { LockError } from '../../foundation/concurrency/lockError.ts';
import {
  TOOL_RESOURCE_DOMAINS,
  type ToolResourceDomainBinding,
} from '../../contracts/ports/tool/toolResourceDomains.ts';
import type { ToolResourceGatePort } from '../../contracts/ports/runtime/toolResourceGatePort.ts';
import { ENV } from '../../contracts/ports/config/envName.ts';

/** 空释放函数（闸关闭/无可声明域时返回）。 */
const noopRelease: LockRelease = (): void => {};

/** 确定性空表：core 不再缺省读进程 env（阶段4-d-5）；生产装配点显式传 `KernelEnv.current()`。 */
const EMPTY_ENV: NodeJS.ProcessEnv = Object.freeze({}) as NodeJS.ProcessEnv;

/** 工具级资源域闸实现。 */
export class ToolResourceGate implements ToolResourceGatePort {
  /** 适配器标识：用于端口注册与诊断日志归组（固定值 'tool-resource-gate'）。 */
  public readonly name = 'tool-resource-gate';

  /**
   * 等待资源域锁的默认上限（毫秒）：120000（2 分钟）。
   *
   * 依据：本闸的锁在**工具执行全程**被持有，而浏览器缺省动作/加载/启动超时分别是
   * 10s / 30s / 30s（`defaults/limits.json`），2 分钟覆盖单次工具调用的常规上限；同时
   * 「无限等」会让调用方的回合永久挂住且无法归因。超时后抛结构化拒绝（可重试），
   * 仍远小于 10 分钟的工具看门狗。
   */
  public static readonly DEFAULT_ACQUIRE_TIMEOUT_MS = 120_000;

  /** 键控读写锁（进程内互斥；跨进程文件锁不在本层——浏览器等宿主资源本就进程独占）。 */
  private readonly lock = new KeyedReadWriteLock();
  /** 闸开关（构造期读 env 一次）。 */
  private readonly enabled: boolean;
  /** 工具 → 域绑定表（缺省取 ports 单一来源；测试可注入以覆盖多域/重复域形态）。 */
  private readonly domains: Readonly<Record<string, readonly ToolResourceDomainBinding[]>>;
  /** 单次 acquire 的等待上限（毫秒；0 = 只允许立即授予，排队即超时）。 */
  private readonly acquireTimeoutMs: number;

  /**
   * @param env 环境变量源（生产装配点必传 `KernelEnv.current()`；测试注入。缺省确定性
   *   空表＝域锁开启默认口径——仅供 core 内兜底装配的夹具路径，阶段4-d-5）。
   * @param options 域绑定表与等待上限（缺省取 ports 单一来源与 {@link DEFAULT_ACQUIRE_TIMEOUT_MS}）。
   * @throws RangeError 等待上限不是 ≥ 0 的整数时（构造期 fail-closed，不把 NaN 透给定时器）。
   */
  public constructor(
    env: NodeJS.ProcessEnv = EMPTY_ENV,
    options: {
      readonly domains?: Readonly<Record<string, readonly ToolResourceDomainBinding[]>> | undefined;
      readonly acquireTimeoutMs?: number | undefined;
    } = {},
  ) {
    this.enabled = env[ENV.toolDomainLocks] !== '0';
    this.domains = options.domains ?? TOOL_RESOURCE_DOMAINS;
    this.acquireTimeoutMs = ToolResourceGate.normalizeTimeout(options.acquireTimeoutMs);
  }

  /**
   * 归一化等待上限：缺省取默认常量；显式值必须是 ≥ 0 的整数。
   * @param requested 调用方注入值。
   * @returns 生效毫秒数。
   * @throws RangeError 注入值非法。
   */
  private static normalizeTimeout(requested: number | undefined): number {
    if (requested === undefined) {
      return ToolResourceGate.DEFAULT_ACQUIRE_TIMEOUT_MS;
    }
    if (!Number.isInteger(requested) || requested < 0) {
      throw new RangeError(
        `ToolResourceGate acquireTimeoutMs must be an integer >= 0, got ${String(requested)}`,
      );
    }
    return requested;
  }

  /**
   * 取工具的资源域绑定（未登记返回空数组；ports 只存纯数据，查询口在消费方）。
   * @param toolName 工具名。
   * @returns 域绑定列表（可能为空）。
   */
  private bindingsOf(toolName: string): readonly ToolResourceDomainBinding[] {
    return this.domains[toolName] ?? [];
  }

  /**
   * 同域绑定合并：一个 domain 只取**最严** mode（`write` 覆盖 `read`）。
   *
   * 为什么必须有这一步：同一 domain 声明 `read` + `write` 时，排序后会先拿读锁、再拿同一
   * 键的写锁——写锁等的是**自己**持有的读锁，形成自死锁（只能靠超时兜底，等于白等）。
   * 合并后每个 domain 至多获取一次，获取序仍按 domain 字典序（跨域 ABBA 防护不变）。
   *
   * @param bindings 原始绑定列表。
   * @returns 按 domain 字典序去重后的绑定（mode 取最严）。
   */
  private static mergeByDomain(
    bindings: readonly ToolResourceDomainBinding[],
  ): readonly ToolResourceDomainBinding[] {
    const strictest = new Map<string, 'read' | 'write'>();
    for (const binding of bindings) {
      const merged =
        binding.mode === 'write' || strictest.get(binding.domain) === 'write' ? 'write' : 'read';
      strictest.set(binding.domain, merged);
    }
    return [...strictest.entries()]
      .sort(([left], [right]) => (left === right ? 0 : left < right ? -1 : 1))
      .map(([domain, mode]) => ({ domain, mode }));
  }

  /**
   * 按声明域获取锁（多域按 domain 字典序，防 ABBA 死锁；同域多条绑定只取最严 mode）。
   * @param toolName 工具名。
   * @param sessionId 发起会话。
   * @param signal 取消信号。
   * @returns 幂等释放函数。
   * @throws LockError 等待被取消（`aborted`）或超过等待上限（`timeout`）时拒绝。
   */
  public async acquire(
    toolName: string,
    sessionId: string,
    signal?: AbortSignal | undefined,
  ): Promise<LockRelease> {
    if (!this.enabled) {
      return noopRelease;
    }
    const bindings = this.bindingsOf(toolName);
    if (bindings.length === 0) {
      return noopRelease;
    }
    const ordered = ToolResourceGate.mergeByDomain(bindings);
    // 统一截止时刻：多域获取共享同一份等待预算（首域等光预算后，后续域只允许立即授予）。
    const deadline = Date.now() + this.acquireTimeoutMs;
    const releases: LockRelease[] = [];
    try {
      for (const binding of ordered) {
        const remainingMs = Math.max(0, deadline - Date.now());
        releases.push(await this.acquireOne(binding, sessionId, signal, remainingMs));
      }
    } catch (error) {
      // 部分获取失败：释放已拿到的（幂等），再把取消/超时上抛。
      for (const release of [...releases].reverse()) release();
      throw error;
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      for (const release of [...releases].reverse()) release();
    };
  }

  /**
   * 获取单域锁（锁键 = 域名 + 会话隔离仅用于观测；互斥是**跨会话**的）。
   *
   * 超时被翻译成带 tool 无关上下文的 `LockError('timeout')`：`KeyedReadWriteLock` 的原文
   * 只含「模式 + 键」，这里补上「资源域 + 上限 + 未执行」的机读语义，调用方据此补配对失败结果。
   *
   * @param binding 域绑定（已按 domain 去重）。
   * @param _sessionId 发起会话（观测用）。
   * @param signal 取消信号。
   * @param timeoutMs 本域可用等待预算（毫秒；0 = 只允许立即授予）。
   * @returns 释放函数。
   * @throws LockError 等待被取消或超时时拒绝。
   */
  private async acquireOne(
    binding: ToolResourceDomainBinding,
    _sessionId: string,
    signal: AbortSignal | undefined,
    timeoutMs: number,
  ): Promise<LockRelease> {
    const options = { signal, timeoutMs };
    try {
      return binding.mode === 'read'
        ? await this.lock.acquireRead(binding.domain, options)
        : await this.lock.acquireWrite(binding.domain, options);
    } catch (error) {
      if (error instanceof LockError && error.code === 'timeout') {
        throw new LockError(
          'timeout',
          `超时（${binding.domain} 资源域，上限 ${String(this.acquireTimeoutMs)}ms）：` +
            `其他会话正在占用该资源，本次工具未执行；请稍后重试（不要并发重发同一条调用）。`,
        );
      }
      throw error;
    }
  }

  /**
   * 观测快照（诊断用）。
   * @returns 锁表计数与峰值。
   */
  public stats(): {
    readonly keys: number;
    readonly readers: number;
    readonly writers: number;
    readonly waiters: number;
  } {
    return this.lock.stats();
  }
}
