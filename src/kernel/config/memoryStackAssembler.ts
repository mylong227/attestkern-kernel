import { dirname, join } from 'node:path';
import { JsonFileKv } from '../adapters/kv/jsonFileKv.ts';
import { WorkspaceGuard } from '../util/workspaceGuard.ts';

import type { LongTermMemoryPort } from '../../contracts/ports/memory/longTermMemory/longTermMemoryPort.ts';
import type { ModelPort } from '../../contracts/ports/model/model.ts';

import type { AttestConfig } from '../../contracts/ports/config/attestConfig.ts';
import { AesGcmTextCodec } from '../adapters/memory/aesGcmTextCodec.ts';
import { FileLongTermMemory } from '../adapters/memory/fileLongTermMemory.ts';
import { FileScratchpad } from '../adapters/memory/fileScratchpad.ts';
import { MemoryExtractor } from '../adapters/memory/memoryExtractor.ts';
import { sharedRepoMapEnginePool } from '../context/repoMap/repoMapEnginePool.ts';
import type { MemoryStack } from "./memoryStackAssembler/memoryStack.ts";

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
    partial: AttestConfig,
    model: ModelPort | undefined,
  ): MemoryStack {
    const guard = new WorkspaceGuard(partial.workspaceRoot ?? process.cwd());
    const memoryPath = guard.resolveSafe(partial.longTermMemoryPath ?? '.attestkern/longterm/memory.jsonl');
    const encrypted = partial.longTermMemoryEncryption !== false && partial.longTermMemoryPath !== undefined;
    const keyFile = encrypted ? guard.resolveSafe(partial.longTermMemoryKeyFile ?? '.attestkern/longterm/memory.key') : undefined;
    const cursorPath = partial.longTermMemoryPath === undefined ? undefined : guard.resolveSafe(join(dirname(memoryPath), 'consolidation-cursors.json'));
    const longTermMemory: LongTermMemoryPort =
      partial.longTermMemory ??
      new FileLongTermMemory(
        memoryPath,
        keyFile !== undefined
          ? new AesGcmTextCodec({
              keyFile,
            })
          : undefined,
        90,
        Date.now,
        0.5,
        true,
        {
          governance: partial.longTermMemoryGovernance !== false,
          persist: partial.longTermMemoryPath !== undefined,
          migratePlaintext: partial.longTermMemoryEncryption !== false,
          ...(partial.longTermMemoryScope !== undefined ? { scopeId: partial.longTermMemoryScope } : {}),
        },
      );
    const memoryExtractor =
      partial.memoryConsolidate === true && model !== undefined
        ? new MemoryExtractor(model, longTermMemory, {
            cursorStore: cursorPath === undefined ? undefined : new JsonFileKv(cursorPath),
            writeTargets: [memoryPath, ...(keyFile === undefined ? [] : [keyFile]), ...(cursorPath === undefined ? [] : [cursorPath])],
            maxFactsPerTurn: partial.memoryConsolidateMaxFacts,
            // G9/M3：默认排除工具输出（投毒闸）；显式开启时抽出的事实标 untrusted。
            includeToolOutput: partial.memoryIncludeToolOutput === true,
            ...(partial.longTermMemoryScope !== undefined ? { scopeId: partial.longTermMemoryScope } : {}),
          })
        : undefined;
    return {
      longTermMemory,
      memoryExtractor,
      repoMapContext: sharedRepoMapEnginePool.engine(),
      scratchpad: new FileScratchpad(() => partial.workspaceRoot ?? process.cwd()),
    };
  }
}
export type { MemoryStack } from "./memoryStackAssembler/memoryStack.ts";
