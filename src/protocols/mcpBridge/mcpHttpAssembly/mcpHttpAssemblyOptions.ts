import type { AttestRuntime } from "../../../contracts/ports/composition/attestRuntime.ts";
import type { McpCtaPort } from "../../../contracts/ports/mcp/mcpCtaPort.ts";
import type { McpInputRequiredPort } from "../../../contracts/ports/mcp/mcpInputRequiredPort.ts";
import type { McpTaskPort } from "../../../contracts/ports/mcp/mcpTaskPort.ts";
import type { McpToolObserverPort } from "../../../contracts/ports/mcp/mcpToolObserverPort.ts";
import type { SkillRegistryPort } from "../../../contracts/ports/skill/skillRegistryPort.ts";
import type { McpServerOptions } from '../../../contracts/ports/mcp/mcpServerOptions.ts';
import type { McpHttpServerConfig } from '../../mcp/mcpHttpSupport/mcpHttpServerConfig.ts';

/** 装配选项。 */
export interface McpHttpAssemblyOptions {
  /** 只为显式装配的受信后端声明能力，不从工作区自动推断。 */
  readonly resources?: McpServerOptions['resources'];
  readonly prompts?: McpServerOptions['prompts'];
  readonly completions?: McpServerOptions['completions'];
  readonly toolContent?: McpServerOptions['toolContent'];
  /** 监听配置（host 必填；port 0 = 内核分配）。 */
  readonly http: McpHttpServerConfig;
  /** 会话上下文（服务端为每个 MCP 会话持有的工具上下文）。 */
  readonly sessionId?: string | undefined;
  /** 工作区根（runtime 无此字段——由配置传入，工具沙箱与文件域依赖它）。 */
  readonly workspaceRoot: string;
  /** 工具面覆盖（缺省用 runtime 的 tools——注入后的工具端口）。 */
  readonly tools?: AttestRuntime['tools'] | undefined;
  /**
   * MRTR live handler（`ask_user` / 审批 / 组合器）。缺省 undefined = 不装配，
   * 服务端保持「不产生 input_required」的旧行为（显式接线才启用，不静默改语义）。
   */
  readonly inputRequired?: McpInputRequiredPort | undefined;
  /** 技能后端（MCP Skills 扩展；缺省不声明/不注册 skills/*）。 */
  readonly skills?: SkillRegistryPort | undefined;
  /** 任务后端（MCP Tasks 扩展；缺省不声明/不注册 tasks/*）。 */
  readonly tasks?: McpTaskPort | undefined;
  /** CTA 校验端口（注入后校验 `_meta.ctxIsolation`）。 */
  readonly cta?: McpCtaPort | undefined;
  /**
   * 裁决/结果观察者（R4/p03-4，可选）。缺省由 `McpHttpAssembly` 用 runtime 的事件端口与
   * `auditRecords` 开关自建（外部调用因此进会话事件流 + 审计链）；显式传 `false` 可关闭
   * 观察（回到旧的无痕行为），传端口则完全使用注入实现。
   */
  readonly toolObserver?: McpToolObserverPort | false | undefined;
}
