import type { ToolCall } from '../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolResult } from '../../contracts/ports/tool/tool/toolResult.ts';
import type { ToolPort } from '../../contracts/ports/tool/tool/toolPort.ts';
import type { CapabilityMetadataTool } from '../adapters/tool/capability/capabilityMetadataTool.ts';

/**
 * 宿主自备工具端口的 `capability_metadata` 装饰器（2026-11-07 审计 P1-46）。
 *
 * ## 为什么需要
 *
 * 宿主注入 `config.tools` 时，组合根会跳过内置注册表——于是 `capability_metadata`
 * （读资产协议元数据的只读工具）**没有模型入口**，而 `capabilityStack` 却是通电的：
 * 资产协议「装了但模型看不到」。本装饰器在宿主端口外包一层，把该工具追加进清单并
 * 分流执行，其余调用原样委托。
 *
 * ## 边界
 *
 * 只追加**一个**只读工具；不改变宿主工具的语义、顺序或重名（宿主若已注册同名工具，
 * 以宿主为准，不重复追加也不覆盖）。
 */
export class CapabilityMetadataToolPort implements ToolPort {
  /**
   * @param inner 宿主自备的工具端口（委托目标）。
   * @param metadata 资产元数据只读工具。
   */
  public constructor(
    private readonly inner: ToolPort,
    private readonly metadata: CapabilityMetadataTool,
  ) {}

  /** 端口名（沿用宿主端口名，便于诊断归因）。
   * @returns 宿主端口名。
   */
  public get name(): string {
    return this.inner.name;
  }

  /**
   * 工具清单（宿主清单 + 元数据工具）。
   * @returns 工具定义列表。
   */
  public list(): readonly ToolDefinition[] {
    return CapabilityMetadataToolPort.append(this.inner.list(), this.metadata.definition);
  }

  /**
   * 供模型上下文的工具子集（同 {@link list} 的追加规则）。
   * @returns 工具定义列表。
   */
  public listDirect(): readonly ToolDefinition[] {
    const base = this.inner.listDirect?.() ?? this.inner.list();
    return CapabilityMetadataToolPort.append(base, this.metadata.definition);
  }

  /**
   * 执行：元数据工具走本地处理器，其余委托宿主端口。
   * @param call 工具调用。
   * @param context 工具上下文。
   * @returns 工具结果。
   */
  public async execute(call: ToolCall, context: ToolContext): Promise<ToolResult> {
    if (call.name === this.metadata.definition.name) {
      return this.metadata.handle(call, context);
    }
    return this.inner.execute(call, context);
  }

  /**
   * 反注册（委托宿主端口；元数据工具本身不在此列）。
   * @param name 工具名。
   * @returns 宿主端口是否确有该工具。
   */
  public unregister(name: string): boolean {
    return this.inner.unregister?.(name) ?? false;
  }

  /**
   * 追加定义（宿主已注册同名工具时不重复追加，以宿主为准）。
   * @param base 宿主工具清单。
   * @param extra 要追加的定义。
   * @returns 追加后的新数组（不修改入参）。
   */
  private static append(
    base: readonly ToolDefinition[],
    extra: ToolDefinition,
  ): readonly ToolDefinition[] {
    return base.some((definition) => definition.name === extra.name) ? base : [...base, extra];
  }
}
