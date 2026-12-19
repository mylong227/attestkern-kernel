import { resolve } from 'node:path';
import type { ProjectInstructionsLoaderPort } from '../../../contracts/ports/context/projectInstructionsLoaderPort.ts';
import type { ProjectInstructionsLoadOptions } from '../../../contracts/ports/context/projectInstructionsLoadOptions.ts';
import type { ProjectInstructionsLoadResult } from '../../../contracts/ports/context/projectInstructionsLoadResult.ts';
import type { CacheEntry } from './cacheEntry.ts';
import type { InstructionReader } from './instructionReader.ts';
import { ProjectInstructions } from '../projectInstructions.ts';

/** 缓存默认有效期（毫秒）。 */
export const DEFAULT_INSTRUCTIONS_TTL_MS = 30_000;

/** 实例缓存的最大键数（有界，避免长驻进程无界增长）。 */
export const MAX_INSTRUCTIONS_CACHE_KEYS = 16;

/**
 * 常驻指令加载器（实例服务，owner = Runtime）。
 *
 * 构造注入 `InstructionReader`（真实文件读取器由组合根构造）、时钟与 TTL/上限；持有**实例级**
 * 有界 TTL 缓存——不再有静态可写字段或测试后门。并行 Runtime 各自持独立实例，缓存互不干扰。
 * `close()` 幂等清空缓存，供 Runtime.dispose 调用。
 */
export class ProjectInstructionsLoader implements ProjectInstructionsLoaderPort {
  private readonly cache = new Map<string, CacheEntry>();

  public constructor(
    private readonly read: InstructionReader,
    private readonly ttlMs: number,
    private readonly maxKeys: number,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * 带实例级 TTL 缓存的加载入口。键由 workspaceRoot / cwd / home / includeLlmsTxt 组成。
   * @param options 加载选项（`read` 由构造注入，忽略 options.read 以保持单一读取来源）。
   * @returns 无可用指令时返回 null。
   */
  public async loadCached(options: ProjectInstructionsLoadOptions): Promise<ProjectInstructionsLoadResult | null> {
    const workspaceRoot = resolve(options.workspaceRoot);
    const cwd = resolve(options.cwd ?? process.cwd());
    const home = ProjectInstructions.homeOf(options.home) ?? '';
    const includeLlmsTxt = options.includeLlmsTxt !== false;
    const key = `${workspaceRoot}|${cwd}|${home}|${includeLlmsTxt}`;
    const now = this.now();
    const hit = this.cache.get(key);
    if (hit !== undefined && hit.expiresAt > now) {
      return hit.result;
    }
    const result = await ProjectInstructions.loadProjectInstructions({
      workspaceRoot: options.workspaceRoot,
      ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
      ...(options.home !== undefined ? { home: options.home } : {}),
      ...(options.includeLlmsTxt !== undefined ? { includeLlmsTxt: options.includeLlmsTxt } : {}),
      read: this.read,
    });
    this.evictIfNeeded(now);
    this.cache.set(key, { result, expiresAt: now + this.ttlMs });
    return result;
  }

  /** 幂等清空实例缓存。 */
  public close(): void {
    this.cache.clear();
  }

  /** 写前收敛：先清过期项，仍超上限则按插入序淘汰最旧一条。 */
  private evictIfNeeded(now: number): void {
    for (const [key, entry] of this.cache) {
      if (entry.expiresAt <= now) {
        this.cache.delete(key);
      }
    }
    while (this.cache.size >= this.maxKeys) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }
}
