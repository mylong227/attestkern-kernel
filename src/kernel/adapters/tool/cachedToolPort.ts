import { createHash } from 'node:crypto';
import type { ToolCall } from '../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolPort } from '../../../contracts/ports/tool/tool/toolPort.ts';
import type { ToolResult } from '../../../contracts/ports/tool/tool/toolResult.ts';
import { Jcs } from '../../receipts/jcs.ts';

/**
 * 确定性读缓存配置（M56）。
 */
export interface ToolCacheOptions {
  /** 缓存条目上限（LRU 淘汰；必须 ≥ 1 的整数，否则构造即 RangeError）。 */
  readonly maxEntries?: number | undefined;
  /**
   * 可缓存工具白名单（默认读族：read_file / glob / grep / list_dir）。
   * 白名单外的工具永不缓存（写族/副作用族不进）。
   */
  readonly cacheableTools?: readonly string[] | undefined;
}

/** 默认可缓存白名单：纯读族（无副作用、同参同果由工作区事实决定）。 */
export const DEFAULT_CACHEABLE_TOOLS: readonly string[] = [
  'read_file',
  'glob',
  'grep',
  'list_dir',
];

/** 一条缓存条目（结果 + 记录时的 callId 不复用——命中时重写 callId）。 */
interface CacheEntry {
  readonly result: ToolResult;
  readonly tick: number;
}

/**
 * 确定性读缓存装饰器（M56）：包 `ToolPort`，白名单内纯读工具按
 * `(toolName, argsDigest, workspaceGeneration)` 记忆命中。
 *
 * ## 四条安全边界（缺一不可）
 *
 * 1. **白名单制**：只有 `cacheableTools` 内的纯读工具进缓存；写族/副作用族永不缓存——
 *    宁可慢，不可把一次真实副作用「缓存掉」；
 * 2. **generation 失效**：缓存键绑定 `WorkspaceFileCoordinator.generation`——任何写临界区
 *    任务成功都会推进代次，全部条目即刻作废（读到的永远是当前工作区事实）；
 * 3. **只缓存成功**：`ok:false` 的结果不缓存（错误路径每次如实重跑，便于上游重试/留痕）；
 * 4. **审批语义不变**：装饰器装配在**审批门之后**的工具注册表出口——缓存命中跳过的是
 *    「重复执行」而不是「重复审批」；命中结果重写本次调用的 `callId`（配对键契约）。
 *
 * 命中/失效统计经 `stats()` 供哨兵与调试（M55 联动面）。
 */
export class CachedToolPort implements ToolPort {
  /** LRU 条目（插入序淘汰）。 */
  private readonly entries = new Map<string, CacheEntry>();
  /** LRU 时钟（命中即触碰，淘汰最久未用）。 */
  private tick = 0;
  /** 命中/未命中/失效计数（观测面）。 */
  private hits = 0;
  private misses = 0;
  private invalidations = 0;
  /** 上一次见到的 generation（变化即全量失效）。 */
  private lastGeneration: number;
  /** 生效上限（构造期校验）。 */
  private readonly maxEntries: number;
  /** 白名单（已归一为集合）。 */
  private readonly cacheable: ReadonlySet<string>;

  public constructor(
    private readonly inner: ToolPort,
    private readonly readGeneration: () => number,
    options: ToolCacheOptions = {},
  ) {
    const max = options.maxEntries ?? 128;
    if (!Number.isInteger(max) || max < 1) {
      throw new RangeError(`ToolCacheOptions.maxEntries must be an integer >= 1, got ${String(max)}`);
    }
    this.maxEntries = max;
    this.cacheable = new Set(options.cacheableTools ?? DEFAULT_CACHEABLE_TOOLS);
    this.lastGeneration = readGeneration();
  }

  /** 装饰端口透传名（与 inner 一致，装配层无感）。 */
  public get name(): string {
    return this.inner.name;
  }

  /** {@inheritdoc ToolPort.list} */
  public list(): readonly ToolDefinition[] {
    return this.inner.list();
  }

  /** {@inheritdoc ToolPort.listDirect}（inner 实现了才透传）。 */
  public listDirect?(): readonly ToolDefinition[] {
    return this.inner.listDirect?.() ?? this.inner.list();
  }

  /** {@inheritdoc ToolPort.unregister}（inner 实现了才透传）。 */
  public unregister?(name: string): boolean {
    return this.inner.unregister?.(name) ?? false;
  }

  /** {@inheritdoc ToolPort.lastFailure}（inner 实现了才透传）。 */
  public lastFailure?(sessionId: string): string | undefined {
    return this.inner.lastFailure?.(sessionId);
  }

  /**
   * 执行（白名单内先查缓存；generation 变化即全量失效）。
   * @param call 工具调用。
   * @param context 工具上下文（透传给 inner）。
   * @returns 结果（命中时重写 callId 为本次调用的 id）。
   */
  public async execute(call: ToolCall, context: ToolContext): Promise<ToolResult> {
    this.invalidateIfGenerationMoved();
    if (!this.cacheable.has(call.name) || call.parseError !== undefined) {
      this.misses += 1;
      return this.inner.execute(call, context);
    }
    const key = CachedToolPort.keyOf(call);
    const cached = this.entries.get(key);
    if (cached !== undefined && this.readGeneration() === this.lastGeneration) {
      this.hits += 1;
      // LRU 触碰。
      this.entries.delete(key);
      this.entries.set(key, { result: cached.result, tick: (this.tick += 1) });
      // 配对键契约：结果必须携带**本次**调用的 callId。
      return { ...cached.result, callId: call.id };
    }
    this.misses += 1;
    const result = await this.inner.execute(call, context);
    if (result.ok) {
      this.entries.set(key, { result, tick: (this.tick += 1) });
      while (this.entries.size > this.maxEntries) {
        const oldest = this.entries.keys().next();
        if (oldest.done) break;
        this.entries.delete(oldest.value);
      }
    }
    return result;
  }

  /** 命中统计（哨兵/调试观测面）。 */
  public stats(): { readonly hits: number; readonly misses: number; readonly invalidations: number; readonly entries: number } {
    return { hits: this.hits, misses: this.misses, invalidations: this.invalidations, entries: this.entries.size };
  }

  /** generation 变化 ⇒ 全量失效（计数一次，entries 清空）。 */
  private invalidateIfGenerationMoved(): void {
    const current = this.readGeneration();
    if (current !== this.lastGeneration) {
      this.lastGeneration = current;
      this.invalidations += this.entries.size;
      this.entries.clear();
    }
  }

  /** 缓存键：`SHA-256(toolName + JCS(arguments))`（参数形状未知 ⇒ JCS fail-closed 路径复用）。 */
  private static keyOf(call: ToolCall): string {
    return createHash('sha256')
      .update(Buffer.from(`${call.name}\n${Jcs.serialize(call.arguments)}`, 'utf8'))
      .digest('hex');
  }
}
