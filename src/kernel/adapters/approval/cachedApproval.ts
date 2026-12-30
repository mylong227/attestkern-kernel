import type { ApprovalDecision } from '../../../contracts/ports/runtime/approval/approvalDecision.ts';
import type { ApprovalPort } from '../../../contracts/ports/runtime/approval/approvalPort.ts';
import type { ApprovalRequest } from '../../../contracts/ports/runtime/approval/approvalRequest.ts';
import { APPROVAL_SOURCE_CAPFLOW_CONFIRM } from '../../../contracts/ports/runtime/approval/approvalRequest.ts';
import { createHash } from 'node:crypto';
import { Jcs } from '../../../foundation/jcs.ts';
import { TOOL_NAMES } from '../../../contracts/ports/tool/toolNames.ts';
import { commandCanonicalizer } from './commandCanonicalizer.ts';
import type { CachedApprovalOptions } from "./cachedApproval/cachedApprovalOptions.ts";
export type { CachedApprovalOptions } from "./cachedApproval/cachedApprovalOptions.ts";

/** 默认缓存上限。 */
const DEFAULT_MAX_ENTRIES = 256;

/**
 * 审批缓存装饰器。
 *
 * 命中的裁决直接返回，未命中才问内层审批端口并写回缓存。
 * 缓存键 = 工具名 + **无损**命令键（或路径原文）+ **入参摘要** + cwd + 策略指纹；任一变化即 miss。
 *
 * **进程内存态、不持久化、无 TTL**：本实现不持久化、不设 TTL——审批裁决依赖运行时策略，
 * 跨进程复用等于把一次人工确认放大成永久放行，属于权限泄漏。
 */
export class CachedApproval implements ApprovalPort {
  /**
   * 审批器标识：固定为 'cached'，用于在多审批后端中区分缓存装饰层。
   */
  public readonly name = 'cached';

  /** 裁决缓存表：缓存键 → 审批裁决（Map 插入序即 LRU 旧→新）。 */
  private readonly store = new Map<string, ApprovalDecision>();
  /** 已撤销等待的调用：迟到裁决只返回给原调用方，不得写回缓存。 */
  private readonly discarded = new Set<string>();
  /** 缓存上限，超出淘汰最久未用条目。 */
  private readonly maxEntries: number;
  /** 是否缓存 deny 裁决（false 则 deny 每次重新询问，更安全）。 */
  private readonly cacheDeny: boolean;
  /** 需要做命令规范化再入键的工具名集合（默认仅 shell）。 */
  private readonly commandTools: ReadonlySet<string>;
  /** 缓存命中次数（可观测/测试用）。 */
  private hitCount = 0;
  /** 缓存未命中次数（可观测/测试用）。 */
  private missCount = 0;

  /**
   * @param inner 被装饰的内层审批端口（缓存未命中时才询问它）。
   * @param options 缓存选项（cwd/策略指纹/上限等，全有默认）。
   */
  public constructor(
    private readonly inner: ApprovalPort,
    private readonly options: CachedApprovalOptions = {},
  ) {
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    this.cacheDeny = options.cacheDeny ?? true;
    this.commandTools = new Set(options.commandTools ?? [TOOL_NAMES.shell]);
  }

  /** 被装饰的审批端口。 */
  public get delegate(): ApprovalPort {
    return this.inner;
  }

  /** 命中次数（可观测/测试用）。 */
  public get hits(): number {
    return this.hitCount;
  }

  /** 未命中次数（可观测/测试用）。 */
  public get misses(): number {
    return this.missCount;
  }

  /** 当前缓存条目数。 */
  public get size(): number {
    return this.store.size;
  }

  /** 裁决请求：命中直接返回，否则问内层后按策略写回。
   *
   * M99 review-r14 P1-2：`source === 'capflow-confirm'` 的请求**旁路缓存**（读写都不过
   * 缓存）——确认门是 per-call 人工裁决，若进缓存，第一次 allow 会被同规则后续任意
   * 参数的调用复用（per-call 确认静默退化为 per-rule 一劳永逸放行，与 2026-11-08 审计
   * P0 的缓存键碰撞同型）。
   * @param request 审批请求（工具名、目标、理由等）。
   * @returns 缓存或内层端口给出的裁决（'allow'/'deny' 等）。
   */
  public async decide(request: ApprovalRequest): Promise<ApprovalDecision> {
    if (request.source === APPROVAL_SOURCE_CAPFLOW_CONFIRM) {
      return await this.inner.decide(request);
    }
    const key = this.keyOf(request);
    const cached = this.store.get(key);
    if (cached !== undefined) {
      this.hitCount += 1;
      this.promote(key, cached);
      return cached;
    }
    this.missCount += 1;
    const waitId = CachedApproval.waitIdOf(request, key);
    const decision = await this.inner.decide(request);
    // 等待期间调用方已超时撤销：只把裁决交回原调用方，不写缓存（否则「迟到允许」被预支）。
    // 2026-12-12 CR P2-3：标记按**调用身份**记（callId），不再按缓存键——同键重试曾能消费掉
    // 真正被撤销那次的标记，使迟到的 allow 重新写回缓存。
    if (this.discarded.delete(waitId)) {
      return decision;
    }
    if (this.shouldCache(decision)) {
      this.put(key, decision);
    }
    return decision;
  }

  /**
   * 撤销等待中的裁决：删除可能已写入的缓存，并登记该键，使迟到裁决不被写回。
   * @param request 已放弃等待的审批请求。
   * @returns 无返回值。
   */
  public discard(request: ApprovalRequest): void {
    this.inner.discard?.(request);
    const key = this.keyOf(request);
    this.store.delete(key);
    this.discarded.add(CachedApproval.waitIdOf(request, key));
    // 遍历一遍键快照，按序删到上限为止（不用 break/return，避免迭代器完成态这种不可达分支）。
    for (const oldest of [...this.discarded.keys()]) {
      if (this.discarded.size > this.maxEntries) {
        this.discarded.delete(oldest);
      }
    }
  }

  /** 恢复裁决直接交给宿主，不进入策略缓存。 */
  public async complete(request: ApprovalRequest, decision: ApprovalDecision, resumeToken: string): Promise<void> {
    this.discard(request);
    await this.inner.complete?.(request, decision, resumeToken);
  }

  /** 清空缓存（策略变更、会话切换时调用）。
   * @returns 无返回值。
   */
  public invalidate(): void {
    this.store.clear();
  }

  /** 是否值得缓存：deny 可配置为不缓存。
   * @param decision 内层端口给出的裁决。
   * @returns 该裁决是否应写入缓存（allow 恒缓存，deny 取决于 cacheDeny）。
   */
  private shouldCache(decision: ApprovalDecision): boolean {
    return decision === 'allow' || this.cacheDeny;
  }
  /** 写入并按 LRU 淘汰。
   * @param key 缓存键。
   * @param decision 待缓存的裁决。
   * @returns 无返回值。
   */
  private put(key: string, decision: ApprovalDecision): void {
    // 已存在则删除重插，保持 LRU 顺序（`delete` 对不存在的键是 no-op，少一条分支）。
    this.store.delete(key);
    this.store.set(key, decision);
    for (const oldest of [...this.store.keys()]) {
      if (this.store.size > this.maxEntries) {
        this.store.delete(oldest);
      }
    }
  }

  /** 命中后提到最新（保持 LRU 顺序）。
   * @param key 缓存键。
   * @param decision 该键对应的裁决（删除重插保持原值）。
   * @returns 无返回值。
   */
  private promote(key: string, decision: ApprovalDecision): void {
    this.store.delete(key);
    this.store.set(key, decision);
  }

  /**
   * 等待身份：`callId` 存在时用「缓存键 + callId」，否则退回缓存键。
   *
   * 用 callId 是为了让「同键重试」与「被撤销的那次等待」互不干扰——缓存键相同不代表是同一次调用。
   * @param request 审批请求。
   * @param key 该请求的缓存键。
   * @returns 撤销标记的键。
   */
  private static waitIdOf(request: ApprovalRequest, key: string): string {
    return request.callId === undefined ? key : `${key}\u0000${request.callId}`;
  }

  /** 构造缓存键：字段顺序固定，保证序列化稳定。
   *
   * 2026-11-08 审计 P0（缓存键碰撞）：命令目标改用 {@link CommandCanonicalizer.cacheKeyOf}
   * ——**无损**键保留引号种类/位置、转义与元字符结构。旧实现用
   * `canonicalKeyOf(canonicalizeCommand(target))`，其 canonical 形态故意丢引号，于是
   * `echo 'a && rm -rf ~'` 与 `echo a && rm -rf ~` 同键：对前者的一次人工放行会静默放行
   * 后者这条任意复合命令（审批缓存成为提权跳板）。非命令工具仍按原文入键（零行为变更）。
   *
   * @param request 审批请求。
   * @returns 由工具名 + 无损命令键/目标 + cwd + 策略指纹序列化成的缓存键。
   */
  private keyOf(request: ApprovalRequest): string {
    const target = this.commandTools.has(request.toolName)
      ? commandCanonicalizer.cacheKeyOf(request.target)
      : request.target;
    // 入参摘要：目标相同但载荷不同的调用不得共享一次人工放行（run_code/MCP/工作流
    // 的 target 常退化为工具名，仅靠 target 不足以区分执行内容）。
    const argsDigest = createHash('sha256')
      .update(Jcs.serialize(request.args ?? {}), 'utf8')
      .digest('hex');
    return JSON.stringify([
      request.sessionId,
      request.toolName,
      target,
      argsDigest,
      this.options.cwd ?? '',
      this.options.policyFingerprint ?? '',
      request.organization ?? null,
    ]);
  }
}
