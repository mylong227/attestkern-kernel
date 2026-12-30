import type { ToolCall } from '../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolPort } from '../../../contracts/ports/tool/tool/toolPort.ts';
import { TOOL_ERROR_CODE, type ToolResult } from '../../../contracts/ports/tool/tool/toolResult.ts';
import type { ToolHandler } from '../../../contracts/ports/tool/toolHandler.ts';
import type { ToolRegistryPort } from '../../../contracts/ports/tool/toolRegistryPort.ts';
import { ApprovalSuspendedError } from '../../../contracts/errors/approvalSuspendedError.ts';
import { CancellationClassifier } from '../../../foundation/cancellationClassifier.ts';
import { ErrorMessage } from '../../../foundation/errorMessage.ts';
import type { RegisteredTool } from "./registryToolPort/registeredTool.ts";
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';

/** 工具聚合适配器：把多个工具定义+处理器组装成一个 ToolPort（可注册/替换/扩展）。 */
export class RegistryToolPort implements ToolPort, ToolRegistryPort {
  /**
   * 端口标识：本聚合适配器在审批/日志中的名称（固定为 'registry'）。
   * 仅用于后端区分与可观测，**不参与工具匹配逻辑** ⇒ 不走 `TOOL_NAMES`（那是工具名，不是端口名）。
   */
  public readonly name = 'registry';

  /** 已注册工具表：工具名 → 定义与处理器的映射。 */
  private readonly tools = new Map<string, RegisteredTool>();

  /** 注册一个工具；重名即抛错。
   * @param definition 工具定义（名称、描述与 JSON Schema 参数）。
   * @param handler 该工具的执行处理器。
   * @returns 无返回值。
   */
  public register(definition: ToolDefinition, handler: ToolHandler): void {
    if (this.tools.has(definition.name)) {
      throw new AttestError(ErrorCode.ALREADY_EXISTS, `工具重复注册: ${String(definition.name)}`);
    }
    this.tools.set(definition.name, { definition, handler });
  }

  /** 全部工具定义。
   * @returns 所有已注册工具的定义列表（按注册顺序）。
   */
  public list(): readonly ToolDefinition[] {
    return [...this.tools.values()].map((entry) => entry.definition);
  }

  /** 反注册工具（插件卸载回收用）；不存在返回 false。
   * @param name 要反注册的工具名。
   * @returns 工具存在且已删除时为 true，否则为 false。
   */
  public unregister(name: string): boolean {
    return this.tools.delete(name);
  }

  /** 供模型上下文的子集：剔除 deferred 工具（#M1 延迟加载）。
   * @returns 非 deferred 工具的定义列表。
   */
  public listDirect(): readonly ToolDefinition[] {
    return this.list().filter((definition) => definition.deferred !== true);
  }

  /** 将指定工具标记为延迟加载（deferred）。未知名忽略。
   * @param names 要标记为 deferred 的工具名列表。
   * @returns 无返回值。
   */
  public markDeferred(names: readonly string[]): void {
    const deferredSet = new Set(names);
    for (const name of deferredSet) {
      const entry = this.tools.get(name);
      if (entry === undefined) {
        continue;
      }
      this.tools.set(name, {
        definition: { ...entry.definition, deferred: true },
        handler: entry.handler,
      });
    }
  }

  /** 执行工具调用（校验 → 分发 → 兜底错误）。
   * @param call 模型发起的工具调用（工具名与实参）。
   * @param context 本次调用的上下文（取消信号、审批端口等）。
   * @returns 普通错误返回失败结果；挂起与取消控制流原样透传。
   */
  public async execute(call: ToolCall, context: ToolContext): Promise<ToolResult> {
    const entry = this.tools.get(call.name);
    if (entry === undefined) {
      return this.failure(call.id, `未知工具: ${String(call.name)}`);
    }
    const validationError = this.validate(call, entry.definition);
    if (validationError !== '') {
      return this.failure(call.id, validationError);
    }
    try {
      const result = await entry.handler(call, context);
      // 配对不变量兜底：**以权威的 `call.id` 覆盖工具自报的 callId**。
      // 存在理由（2026-10-01 审计）：`agentIdentityTool` 恒返回 `callId: ''`，投影层会产出
      // 「`assistant(tool_calls)` 声明 id=X、紧随的 tool 消息却带 `tool_call_id:''`」的孤儿配对，
      // OpenAI/DeepSeek 兼容端点直接 HTTP 400；更糟的是事件已落盘，会话 resume 后依旧 400 且不可自愈。
      // 在此处归一即可让「任何工具都无法破坏该不变量」，而不是逐个工具自查。
      return { ...result, callId: call.id };
    } catch (error) {
      if (ApprovalSuspendedError.is(error) || CancellationClassifier.isCancelled(error, context.signal)) throw error;
      return { ...this.failure(call.id, ErrorMessage.of(error)), errorCode: TOOL_ERROR_CODE.executionError };
    }
  }

  /** 校验调用参数（必填 + 类型）。
   * @param call 待校验的工具调用实参。
   * @param definition 目标工具定义（含参数 Schema）。
   * @returns 校验通过返回空字符串，否则返回首条错误的中文描述。
   */
  private validate(call: ToolCall, definition: ToolDefinition): string {
    const schema = definition.parameters;
    for (const key of schema.required ?? []) {
      if (!(key in call.arguments)) {
        return `缺少必填参数: ${String(key)}`;
      }
    }
    for (const key of Object.keys(call.arguments)) {
      const expected = this.expectedType(schema.properties[key]);
      if (expected === undefined) {
        continue;
      }
      if (!this.matchesType(call.arguments[key], expected)) {
        return `参数 ${String(key)} 类型不符: 期望 ${String(expected)}, 实际 ${String(this.typeNameOf(call.arguments[key]))}`;
      }
    }
    return '';
  }

  /** 判断实参是否符合期望类型（array/null 无法由 typeof 区分，须特判）。
   * @param value 待判断的实参值。
   * @param expected Schema 期望的类型名（如 'string'、'array'）。
   * @returns 实参类型与期望一致时为 true，否则为 false。
   */
  private matchesType(value: unknown, expected: string): boolean {
    if (expected === 'array') {
      return Array.isArray(value);
    }
    return typeof value === expected;
  }

  /** 实参的实际类型名（错误信息用，array/null 同样需特判）。
   * @param value 待探测类型的值。
   * @returns 值的类型名（'array'、'null' 或 typeof 结果）。
   */
  private typeNameOf(value: unknown): string {
    if (Array.isArray(value)) {
      return 'array';
    }
    if (value === null) {
      return 'null';
    }
    return typeof value;
  }

  /** 提取属性的期望类型。
   * @param raw Schema 中某属性的定义（可能是任意结构）。
   * @returns 属性声明的类型名；无对象结构或无字符串 type 时为 undefined（不校验）。
   */
  private expectedType(raw: unknown): string | undefined {
    if (typeof raw !== 'object' || raw === null || !('type' in raw)) {
      return undefined;
    }
    return typeof raw.type === 'string' ? raw.type : undefined;
  }

  /** 构造失败结果。
   * @param callId 对应的工具调用 ID（用于结果与调用配对）。
   * @param error 面向模型的错误描述。
   * @returns ok=false 的工具结果。
   */
  private failure(callId: string, error: string): ToolResult {
    return { callId, ok: false, error };
  }
}
