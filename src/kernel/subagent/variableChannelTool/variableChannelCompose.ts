import type { ToolPort } from '../../../contracts/ports/tool/tool/toolPort.ts';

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
      verificationSource: typeof base.verificationSource === 'function'
        ? base.verificationSource.bind(base) : base.verificationSource,
      ...(base.releaseVerification && { releaseVerification: base.releaseVerification.bind(base) }),
      ...(base.lastFailure === undefined ? {} : { lastFailure: base.lastFailure.bind(base) }),
      execute: (call, context) =>
        call.name === channel.name ? channel.execute(call, context) : base.execute(call, context),
    };
  }
}
