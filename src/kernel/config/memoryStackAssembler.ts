import { join } from 'node:path';

import type { ModelPort } from '../../contracts/ports/model/model.ts';
import type { LongTermMemoryPort } from '../../contracts/ports/memory/longTermMemory.ts';

import { FileLongTermMemory } from '../adapters/memory/fileLongTermMemory.ts';
import { MemoryExtractor } from '../adapters/memory/memoryExtractor.ts';
import { AesGcmTextCodec } from '../adapters/memory/aesGcmTextCodec.ts';
import { RepoMapEngineProvider } from '../context/repoMap/repoMapEngineProvider.ts';
import type { RepoMapContextEngine } from '../context/repoMap/repoMapContextEngine.ts';
import { FileScratchpad } from '../adapters/memory/fileScratchpad.ts';
import type { ScratchpadPort } from '../../contracts/ports/memory/scratchpad.ts';
import type { OmniHarnessConfig } from '../../contracts/ports/config/omniHarnessConfig.ts';

/**
 * 记忆栈装配（2026-11-04 拆线，盘点 §4.5 / PLAN §9）：
 * 保留**真实存储与检索**（文件记忆 / 加密 / 回合末蒸馏 / repo-map / 便签），
 * 删除隐喻算子层——共振场（作者对照实验实测 hitRate@5 50% vs base 100%，负结果存档于
 * git 历史 attic/2026-11-03）、宇宙网（只是共振场的端口别名）、QEC（`repair` 会把人为
 * 单字符编辑当错误 XOR 回旧值，开启即数据损坏）、免疫监控 / 信念引擎 / 热退火
 * （常量探针驱动的隐喻动力学，从未有真实行为可观察）。
 */
export class MemoryStackAssembler {
  /**
   * 装配长期记忆栈（组合根一侧）：基础存储 → 加密 → 蒸馏器，直连组合根。
   * @param partial 未解析的运行配置。
   * @param model 已装配的模型端口（供回合末蒸馏器使用；undefined 则只支持显式 remember）。
   * @returns 记忆栈切片。
   */
  public static assembleMemoryStack(
    partial: OmniHarnessConfig,
    model: ModelPort | undefined,
  ): MemoryStack {
    const memoryPath =
      partial.longTermMemoryPath ??
      join(partial.workspaceRoot, '.omniharness', 'longterm', 'memory.jsonl');
    const longTermMemory: LongTermMemoryPort =
      partial.longTermMemory ??
      new FileLongTermMemory(
        memoryPath,
        partial.longTermMemoryEncryption === true
          ? new AesGcmTextCodec({
              keyFile:
                partial.longTermMemoryKeyFile ??
                join(partial.workspaceRoot, '.omniharness', 'longterm', 'memory.key'),
            })
          : undefined,
        90,
        Date.now,
        0.5,
        true,
        { governance: partial.longTermMemoryGovernance !== false },
      );
    const memoryExtractor =
      partial.memoryConsolidate !== false && model !== undefined
        ? new MemoryExtractor(model, longTermMemory, {
            maxFactsPerTurn: partial.memoryConsolidateMaxFacts,
            // G9/M3：默认排除工具输出（投毒闸）；显式开启时抽出的事实标 untrusted。
            includeToolOutput: partial.memoryIncludeToolOutput === true,
          })
        : undefined;
    return {
      longTermMemory,
      memoryExtractor,
      repoMapContext: RepoMapEngineProvider.engine(),
      scratchpad: new FileScratchpad(() => partial.workspaceRoot ?? process.cwd()),
    };
  }
}

/**
 * 长期记忆栈切片：直接并入 `ResolvedConfig` 的字段子集。
 * 下游（工具、蒸馏器）共用同一实例，保证单一状态源。
 */
export interface MemoryStack {
  /** 长期记忆端口（文件落盘，可选 AES-256-GCM 逐行加密）。 */
  readonly longTermMemory: LongTermMemoryPort;
  /** 回合末蒸馏器（#S28，可选）：模型存在且未关自动沉淀时构造，否则 undefined。 */
  readonly memoryExtractor: MemoryExtractor | undefined;
  /**
   * repo-map 上下文引擎（P2.2 单例收敛）：组合根唯一构造点，经 `ResolvedConfig`
   * 注入 `StepRunnerDeps`；进程内 TTL 缓存状态随实例走组合根生命周期。
   */
  readonly repoMapContext: RepoMapContextEngine;
  /** 跨重置便签（T3.4）：组合根构造，上下文重置后读回交接物恢复任务。 */
  readonly scratchpad: ScratchpadPort;
}
