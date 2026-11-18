import type { ToolCall, ToolContext, ToolDefinition, ToolPort, ToolResult } from '../../contracts/ports/tool/tool.ts';
import { TOOL_NAMES } from '../../contracts/ports/tool/toolNames.ts';
import { KernelTexts } from '../util/kernelTexts.ts';

/**
 * `get_variable` 数据信道工具（M103，Multi-CaMeL 双通道契约的子代侧读取端）。
 *
 * 为什么需要（boundary laundering 防御）：父代理把工具输出嵌进 `task` 自然语言 =
 * 指令/数据混流，子代理把污点值当可信指令。双通道把**数据**从指令里拆出来：
 * 数据经 `variables` 显式传入、子代只能经本工具按键读取——每次读取都是一次真实
 * 工具调用（落事件流、过门禁、可审计），跨边界 provenance 得以保留。
 *
 * 诚实边界：本工具只提供信道，不做值级污点传播（值本身不带 capability 标签）；
 * 完整的 capability 保持需解释器级 provenance（R15+）。
 */
export class VariableChannelTool {
  /** 工具定义（get_variable：按键读数据信道值）。 */
  public readonly definition: ToolDefinition = {
    name: TOOL_NAMES.getVariable,
    description: KernelTexts.get('variableChannelTool.definition.description'),
    parameters: {
      type: 'object',
      properties: {
        key: {
          type: 'string',
          description: KernelTexts.get('variableChannelTool.definition.key.description'),
        },
      },
      required: ['key'],
    },
  };

  /** 纯实例类（只读快照持有），无静态成员。 */
  public constructor(private readonly variables: Readonly<Record<string, unknown>>) {}

  /** 读取一个数据信道值（缺键 ⇒ ok:false 结果，不抛）。 */
  public handle(call: ToolCall, _context: ToolContext): ToolResult {
    const key = typeof call.arguments['key'] === 'string' ? call.arguments['key'] : '';
    if (key === '') {
      return {
        callId: call.id,
        ok: false,
        error: KernelTexts.get('variableChannelTool.handle.error.1'),
      };
    }
    if (!(key in this.variables)) {
      return {
        callId: call.id,
        ok: false,
        error: KernelTexts.get('variableChannelTool.handle.error.2', { arg0: key }),
      };
    }
    const value = this.variables[key];
    return {
      callId: call.id,
      ok: true,
      output:
        typeof value === 'string'
          ? value
          : KernelTexts.get('variableChannelTool.handle.json', {
              arg0: JSON.stringify(value ?? null),
            }),
    };
  }

  /** 组合出子代工具端口（与既有工具视图并列；单工具端口）。 */
  public asPort(): ToolPort {
    return {
      name: TOOL_NAMES.getVariable,
      list: () => [this.definition],
      execute: async (call, context) => this.handle(call, context),
    };
  }
}

/** 双端口并列组合（M103：既有工具视图 + get_variable 信道；零依赖组合器）。 */
export class VariableChannelCompose {
  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /**
   * 把数据信道端口并列到基础工具视图上。
   * @param base 基础工具视图（已做白名单裁剪与递归剔除）。
   * @param channel get_variable 信道端口。
   * @returns 组合端口（list = 两者并集；execute 按 name 路由）。
   */
  public static compose(base: ToolPort, channel: ToolPort): ToolPort {
    const definitions = [...base.list(), ...channel.list()];
    return {
      name: `${base.name}+${channel.name}`,
      list: () => definitions,
      execute: (call, context) =>
        call.name === channel.name ? channel.execute(call, context) : base.execute(call, context),
    };
  }
}
