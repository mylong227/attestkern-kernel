import { TOOL_NAMES } from '../../contracts/ports/tool/toolNames.ts';
import type { ToolCall } from '../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolPort } from '../../contracts/ports/tool/tool/toolPort.ts';
import type { ToolResult } from '../../contracts/ports/tool/tool/toolResult.ts';

/**
 * @beta
 * 受限工具端口：按白名单裁剪工具视图。
 * 既裁剪 `list()`（模型看不到未授权工具），也在 `execute()` 侧 fail-closed 拦截——
 * 双保险，模型口述出未授权工具也无法执行。
 */
export class ToolSubset implements ToolPort {
  /** 端口名：受限工具子集（subset）。 */
  public readonly name = 'subset';

  private readonly allowed: ReadonlySet<string>;

  public constructor(
    private readonly inner: ToolPort,
    allowed: ReadonlySet<string>,
    private readonly verificationSessionId?: string,
  ) {
    // run_code 持有外层注册表，无法继承本次授权。所有受限视图都必须排除该入口。
    const scoped = new Set(allowed);
    scoped.delete(TOOL_NAMES.runCode);
    this.allowed = scoped;
  }

  /** 与缓存装饰器一样，仅透传实际验证来源。 */
  public get verificationSource(): ToolPort['verificationSource'] {
    const source = this.inner.verificationSource;
    return typeof source === 'function' ? source.bind(this.inner)
      : source ?? (this.inner.lastFailure === undefined ? false : undefined);
  }

  public releaseVerification(sessionId: string): void {
    this.inner.releaseVerification?.(sessionId);
  }

  /** 白名单内的工具定义。 */
  public list(): readonly ToolDefinition[] {
    return this.inner.list().filter((definition) => this.allowed.has(definition.name));
  }

  /** 供模型上下文的子集：白名单 ∩ 内层 listDirect（剔除 deferred 工具）。 */
  public listDirect(): readonly ToolDefinition[] {
    const inner = this.inner.listDirect?.() ?? this.inner.list();
    return inner.filter((definition) => this.allowed.has(definition.name));
  }

  /** 执行（白名单次校验）。 */
  public async execute(call: ToolCall, context: ToolContext): Promise<ToolResult> {
    if (!this.allowed.has(call.name)) {
      return { callId: call.id, ok: false, error: `子智能体未被授权调用工具: ${String(call.name)}` };
    }
    return this.inner.execute(call, this.verificationSessionId === undefined
      ? context : { ...context, verificationSessionId: this.verificationSessionId });
  }

  /**
   * 写时自验证的最近失败读取面（透明转发）。
   *
   * 2026-12-12 CR R3-U6：子代工具视图现在套的是**装饰后**端口，`lastFailure` 必须一并透传；
   * 否则「子代理的写源码调用已过自验证」这一事实对完成闸门不可见（旧实现整条装饰被旁路）。
   * @param sessionId 子会话 id。
   * @returns 失败摘要；内层未实现该通道时为 undefined。
   */
  public lastFailure(sessionId: string): string | undefined {
    return this.inner.lastFailure?.(sessionId);
  }

  /** 授权的工具名集合（观测用）。 */
  public allowedNames(): readonly string[] {
    return [...this.allowed];
  }
}
