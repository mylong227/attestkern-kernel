import { HarnessTexts } from '../../../util/harnessTexts/harnessTexts.ts';
import { RuntimeFlags } from "../../runtimeFlags.ts";
import type { RuntimeFlagsPort } from '../../../../contracts/ports/runtime/runtimeFlagsPort.ts';
import type { TaskComplexity } from "./taskComplexity.ts";

/** 规划要求系统消息（回合级强制指令）。 */
export class PlanningDirective {
  /**
   * 构造规划要求文本。
   * @param complexity 分类结论。
   * @returns 系统消息正文。
   */
  public static text(complexity: TaskComplexity): string {
    const why =
      complexity.reasons.length === 0
        ? HarnessTexts.planningReason('reasonFallback')
        : complexity.reasons.join(`；`);
    return HarnessTexts.planningDirective(why);
  }

  /**
   * 是否启用回合级规划强制（`ATTESTKERN_PLANNING_GUARD=0` 可关闭，供测试/特殊部署）。
   * @param flags 组合根注入的旋钮快照（可选；缺省回退当前 env，兼容直接调用）。
   * @returns 启用时为 true。
   */
  public static enabled(flags?: RuntimeFlagsPort): boolean {
    return RuntimeFlags.resolve(flags).planningGuardEnabled;
  }
}
