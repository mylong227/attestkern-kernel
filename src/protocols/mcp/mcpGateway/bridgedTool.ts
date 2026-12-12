import type { ToolDefinition } from '../../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolHandler } from '../../../contracts/ports/tool/toolHandler.ts';

/**
 * 一条已桥接的工具登记（含注册材料）。
 *
 * 2026-12-12 CR5/p25-5：保留 `definition`/`handler` 使清单替换可回滚——注册期失败时把旧清单
 * 原样装回，而不是留下半份新清单。
 */
export interface BridgedTool {
  /** 注册进本地工具面的名字（带服务器前缀）。 */
  readonly name: string;
  /** 归属服务器（卸载按归属判定，不按名字前缀猜）。 */
  readonly server: string;
  /** 注册用的工具定义。 */
  readonly definition: ToolDefinition;
  /** 注册用的处理器（失败回滚时原样装回）。 */
  readonly handler: ToolHandler;
}
