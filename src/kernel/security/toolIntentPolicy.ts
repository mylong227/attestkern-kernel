import { ENV } from '../../contracts/ports/config/envName.ts';
import { adapterEnvironment } from '../config/api/adapterEnvironment.ts';
import type { ToolIntentMode } from './toolIntentPolicy/toolIntentMode.ts';
import { ToolIntentPolicy as ToolIntentPolicyCore } from '../util/api/toolIntent.ts';

/**
 * 工具意图策略公开面（阶段4-d-7，ADR-007）：
 * 判定实现真源迁 `kernel/util/toolIntentPolicy.ts`，本类保留公开 API 与 env 解析入口，
 * 仅薄委托，不复制第二份分类/判定逻辑（阶段5退役）。
 */
export class ToolIntentPolicy extends ToolIntentPolicyCore {
  /**
   * @param mode 策略模式（缺省读 `ATTESTKERN_INTENT_POLICY`，未设为 shadow）。
   */
  public constructor(mode: ToolIntentMode = ToolIntentPolicy.modeFromEnv()) {
    super(mode);
  }

  /**
   * 从环境变量解析模式（env 唯一读取点仍在 KernelEnv；启动层调用）。
   * 未知值 fail-closed 到 shadow（不静默变 enforce）。
   * @returns 模式。
   */
  public static modeFromEnv(): ToolIntentMode {
    const raw = adapterEnvironment.raw(ENV.intentPolicy);
    if (raw === 'off' || raw === 'shadow' || raw === 'enforce') return raw;
    return 'shadow';
  }
}

export type { ToolIntentKind, ToolIntentRisk } from '../../contracts/ports/security/toolIntent.ts';
export type { ToolIntent } from './toolIntentPolicy/toolIntent.ts';
export type { ToolIntentDecision } from './toolIntentPolicy/toolIntentDecision.ts';
export type { ToolIntentMode } from './toolIntentPolicy/toolIntentMode.ts';
