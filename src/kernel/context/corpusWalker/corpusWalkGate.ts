import { lstatSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { WorkspaceFileWalker } from "../../util/workspaceFileWalker.ts";
import type { CorpusWalkDecision } from "./corpusWalkDecision.ts";
import type { WalkState } from "./walkState.ts";

/**
 * 单个目录项的闸门（2026-11-08 审计 P2）。
 *
 * 此前 `walkInto`（同步）与 `walkIntoAsync`（可让出）**逐字重复**同一套判定：忽略清单、
 * 符号链接跳过、`isFile` / 源码类型过滤、单文件字节上限、`remaining` / `bytesLeft` 记账与
 * 截断置位。第二份手写必然漂移（且已漂移：注释承诺「产物逐位相同」却没有专属判据）。
 * 现收敛为本类唯一实现，两条驱动只保留「读目录 → 递归 →（异步）让出」的骨架上差异。
 *
 * 判定是**有状态**的：命中上限时置位 `state.truncated`；纳入文件时就地追加 `state.out`
 * 并同步扣减 `remaining` / `bytesLeft`、累加 `bytesTaken`——记账与判定同一处，不可能只做一半。
 */
export class CorpusWalkGate {
  // 纯静态类：全部入口均为 static，任何路径都不会实例化，构造器体运行期不可达。
  /* v8 ignore next 1 */
  private constructor() {}

  /**
   * 读取目录项并排序（`readdir` 失败 fail-closed 返回空表：不可读目录不阻断其余枝）。
   * @param dir 当前目录。
   * @returns 升序目录项（两条驱动共用同一顺序，保证产物确定性）。
   */
  public static sortedEntries(dir: string): readonly string[] {
    try {
      return readdirSync(dir).sort();
    } catch {
      return [];
    }
  }

  /**
   * 判定单个目录项，并在「纳入」时就地记账 / 在「截断」时置位状态。
   * @param state 遍历状态（就地更新）。
   * @param dir 当前目录。
   * @param absRoot 相对路径基准。
   * @param entry 目录项名。
   * @returns 判定结果（驱动据此递归或停止）。
   */
  public static step(
    state: WalkState,
    dir: string,
    absRoot: string,
    entry: string,
  ): CorpusWalkDecision {
    const abs = join(dir, entry);
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(abs);
    } catch {
      return 'skip';
    }
    // 符号链接一律跳过：跟随链接可能越出语料根（环、工作区外目录）且产物不可复现。
    if (st.isSymbolicLink()) {
      return 'skip';
    }
    if (st.isDirectory()) {
      if (entry.startsWith('.') || WorkspaceFileWalker.DEFAULT_IGNORED_DIRS.has(entry)) {
        return 'skip';
      }
      return 'descend';
    }
    if (!st.isFile() || !CorpusWalkGate.isIndexable(entry)) {
      return 'skip';
    }
    if (st.size > state.maxFileBytes) {
      state.skippedLarge += 1;
      return 'skip';
    }
    if (state.remaining <= 0 || st.size > state.bytesLeft) {
      state.truncated = true;
      return 'truncate';
    }
    state.out.push(relative(absRoot, abs).split(sep).join('/'));
    state.remaining -= 1;
    state.bytesLeft -= st.size;
    state.bytesTaken += st.size;
    return 'include';
  }

  /**
   * 该文件名是否是本遍历器纳入的源码类型。
   * @param name 文件名。
   * @returns `.ts` / `.js` / `.py` 之一时为 true。
   */
  private static isIndexable(name: string): boolean {
    return name.endsWith('.ts') || name.endsWith('.js') || name.endsWith('.py');
  }
}
