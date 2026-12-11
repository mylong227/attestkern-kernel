import type { AttestRuntime } from "../../../../contracts/ports/composition/attestRuntime.ts";
import type { McpCtaPort } from "../../../../contracts/ports/mcp/mcpCtaPort.ts";
import type { McpInputRequiredPort } from "../../../../contracts/ports/mcp/mcpInputRequiredPort.ts";
import type { McpTaskPort } from "../../../../contracts/ports/mcp/mcpTaskPort.ts";
import type { SkillRegistryPort } from "../../../../contracts/ports/skill/skillRegistryPort.ts";
import type { McpHttpServerConfig } from '../../../../protocols/mcp/mcpHttpSupport/mcpHttpServerConfig.ts';

/** 装配选项。 */
export interface McpHttpAssemblyOptions {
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
}
