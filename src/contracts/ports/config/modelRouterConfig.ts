import type { ModelRouterEntryConfig } from './modelRouterEntryConfig.ts';
import type { RouterStrategy } from '../model/routerStrategy.ts';

/**
 * 模型路由配置（#B4）。
 *
 * 已从 `config/configFile.ts` 外迁到 ports/config：原文件退化为纯再导出桶，调用点零改动。
 * 2026-11-07 审计 P2：`strategy` 此前是裸 `string`（与同层既有 `RouterStrategy` 联合重复），
 * 拼错策略名只能在运行期才暴露。
 */
export interface ModelRouterConfig {
  readonly strategy: RouterStrategy;
  readonly entries: readonly ModelRouterEntryConfig[];
  /** by-task 策略下仅匹配该 role 的消息（可选）。 */
  readonly taskField?: string;
  /** by-role 策略：角色 → 模型名（角色未映射时回退第一个 entry）。 */
  readonly roles?: Readonly<Record<string, string>>;
}
