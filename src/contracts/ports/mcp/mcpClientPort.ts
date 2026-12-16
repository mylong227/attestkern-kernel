/**
 * MCP 客户端端口：连接**单个**外部 MCP 服务器后的可用操作面。
 *
 * SDK 与原生无状态客户端共用此端口，固定最新版协议。
 * initialize 表示完成 server/discover，不发送旧握手；异步任务和输入恢复由内核驱动。
 */
import type { TaintAttestation } from '../security/contextTaint/taintAttestation.ts';
import type { McpTaskRecord } from './mcpTaskPort.ts';
import type { McpSkillDescriptor } from './mcpProtocolTypes.ts';
import type {
  McpCallToolResult,
  McpInitializeResult,
  McpPromptDescriptor,
  McpResourceContent,
  McpResourceDescriptor,
  McpToolDescriptor,
} from './mcpProtocolTypes.ts';

/**
 * @beta
 * MCP 客户端端口（握手 → 列工具 → 调工具 / 资源 / 提示模板）。
 */
export interface McpClientPort {
  /**
   * 订阅「工具列表变化」通知（`notifications/tools/list_changed`，可选）。
   *
   * 不支持该通知的客户端可不实现；网关只在方法存在时挂回调，并重新 `listTools` +
   * 替换本地注册（2026-10-21）。
   * @param listener 变化回调。
   * @returns 无返回值。
   */
  onToolsChanged?(listener: () => void): void;
  /**
   * 握手，返回服务端信息与能力。
   *
   * @returns initialize 结果（协议版本 / 能力 / serverInfo）。
   */
  initialize(): Promise<McpInitializeResult>;

  /**
   * 列举远端工具。
   *
   * @returns 工具描述列表（服务端未声明 tools 能力时为空列表）。
   */
  listTools(): Promise<readonly McpToolDescriptor[]>;

  /**
   * 调用远端工具。
   *
   * @param name 远端工具名（**不带**本地注册时加的服务器前缀）。
   * @param args 工具实参。
   * @param ctxIsolation CTA 信封（可选；现代客户端写入 `_meta.ctxIsolation`）。
   * @returns 调用结果（isError=true 表示远端工具自身报告失败）。
   */
  callTool(
    name: string,
    args: Record<string, unknown>,
    ctxIsolation?: TaintAttestation,
    signal?: AbortSignal,
  ): Promise<McpCallToolResult>;
  /** 查询异步任务（MCP Tasks；不支持该扩展的实现可省略）。 */
  getTask?(taskId: string, signal?: AbortSignal): Promise<McpTaskRecord | undefined>;
  /** 回填异步任务输入（可选）。 */
  updateTask?(taskId: string, inputResponses: unknown, signal?: AbortSignal): Promise<McpTaskRecord | undefined>;
  /** 取消异步任务（可选）。 */
  cancelTask?(taskId: string, signal?: AbortSignal): Promise<McpTaskRecord | undefined>;
  /** 校验工具的最终结构化输出；延迟任务恢复后仍使用同一 outputSchema。 */
  validateToolResult?(name: string, result: unknown): void;
  /** 列举技能（MCP Skills；不支持该扩展的实现可省略）。 */
  listSkills?(): Promise<readonly McpSkillDescriptor[]>;
  /** 获取技能（含 instructions；可选）。 */
  getSkill?(name: string): Promise<McpSkillDescriptor | undefined>;

  /**
   * 列举远端资源。
   *
   * @returns 资源描述列表。
   */
  listResources(): Promise<readonly McpResourceDescriptor[]>;

  /**
   * 读取远端资源。
   *
   * @param uri 资源 URI。
   * @returns 资源内容。
   */
  readResource(uri: string): Promise<McpResourceContent>;

  /**
   * 列举远端提示模板。
   *
   * @returns 提示模板描述列表。
   */
  listPrompts(): Promise<readonly McpPromptDescriptor[]>;

  /**
   * 获取远端提示模板。
   *
   * @param name 模板名。
   * @param args 模板实参（缺省空对象）。
   * @returns 首条消息的文本内容（缺失为空串）。
   */
  getPrompt(name: string, args?: Record<string, unknown>): Promise<string>;

  /**
   * 心跳检测。
   *
   * @returns 服务端可响应为 true（任何失败一律收敛为 false，不抛错）。
   */
  ping(): Promise<boolean>;

  /**
   * 关闭连接：立即拒绝全部在途请求（fail-fast），此后拒绝新请求。
   *
   * @param reason 拒绝原因（用于错误消息）。
   * @returns 无返回值。
   */
  close(reason?: string): void;
}
