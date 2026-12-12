import type { AttestConfig } from '../../contracts/ports/config/attestConfig.ts';
import type { ResolvedConfig } from '../../contracts/ports/config/resolvedConfig.ts';

/**
 * 配置重基（组合根资产）：把一份**已解析**配置里的「声明式字段」原样搬到新的工作区根上。
 *
 * 存在的理由（2026-09-19 能力盘点，与被修的数处「声明未接线」同源）：
 * 服务端「切换项目」曾手工只写 9 个键去调 `ConfigFactory.build`，其余几十个字段
 * （`fragments` / `selfVerify` / `lspServer` / `costBudgetUsd` / `deferredTools` …）
 * **全部被静默丢弃**——最直接的后果是：**切换工作区后系统提示整段消失**，
 * 模型从此在没有行为准则的情况下继续跑（`fragments` 恰恰是宿主注入提示的通道）。
 *
 * 本类把「以旧配置为基线重基」变回默认行为，并显式声明**必须丢弃**的字段及其判据：
 * 凡「装配期就把某个工作区路径烘进对象内部」的端口（工具端口持有 `workspaceRoot`、
 * 外溢端口持有 `<workspace>/.attestkern/spill`、长期记忆端口持有 memory.jsonl 路径、
 * 沙箱端口持有遏制边界），一律不得跨工作区复用，必须由装配层按新根重造。
 *
 * 判据可复核：凡以 `partial.X` 为输入、把根路径烘进返回对象的字段
 * （见 `src/kernel/config/corePorts.ts` 的装配注释），都应进 {@link ConfigRebase.WORKSPACE_COUPLED}。
 */

/** 配置重基器。 */
export class ConfigRebase {
  /**
   * 因「捕获了具体工作区」而必须丢弃、交由装配层按新根重造的字段。
   *
   * - `tools`：`defaultTools(seed.workspaceRoot, …)` 把根烘进 read/write/edit/list/patch/grep/glob 等工具；
   * - `spill`：默认文件外溢后端落在 `<workspace>/.attestkern/spill`；
   * - `longTermMemory`：默认长期记忆落在 `<workspace>/.attestkern/longterm/memory.jsonl`；
   * - `sandbox` / `elevatedSandbox`：2026-12-12 CR4——沙箱端口把遏制边界（`PathBoundary`）
   *   烘进实例；跨工作区复用会把「旧工作区」当成可写区、把新工作区当区外，
   *   于是新旧两个项目的遏制边界同时错位（见 {@link ConfigRebase.forWorkspace} 的 rescope）。
   */
  public static readonly WORKSPACE_COUPLED: readonly string[] = [
    'tools',
    'spill',
    'longTermMemory',
    'sandbox',
    'elevatedSandbox',
  ];

  /**
   * 以既有配置为基线，重基到新的工作区根。
   *
   * @param config 当前已解析配置（其声明式字段将被继承）。
   * @param workspaceRoot 新的工作区根目录。
   * @returns 可直接交给 `ConfigFactory.build` 的未解析配置（工作区耦合端口已剔除）。
   */
  public static forWorkspace(config: ResolvedConfig, workspaceRoot: string): AttestConfig {
    const base: Record<string, unknown> = { ...config };
    for (const key of ConfigRebase.WORKSPACE_COUPLED) {
      delete base[key];
    }
    // 沙箱优先按新根 rescope（同策略同 profile，只换边界）；不支持 rescope 的实现
    // 交给装配层按新根重建——绝不能把旧根的遏制边界带过去。
    const rebasedSandbox = config.sandbox?.rescope?.(workspaceRoot);
    if (rebasedSandbox !== undefined) {
      base['sandbox'] = rebasedSandbox;
    }
    const rebasedElevated = config.elevatedSandbox?.rescope?.(workspaceRoot);
    if (rebasedElevated !== undefined) {
      base['elevatedSandbox'] = rebasedElevated;
    }
    return { ...(base as unknown as AttestConfig), workspaceRoot };
  }
}
