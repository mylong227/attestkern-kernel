import { bootstrapTexts } from "../bootstrapTexts.ts";
import type { ModelProbeTextKey } from "../reportTexts/modelProbeTextKey.ts";
import type { SandboxCapabilityTextKey } from "../reportTexts/sandboxCapabilityTextKey.ts";
import type { WorkspaceTrustTextKey } from "../reportTexts/workspaceTrustTextKey.ts";
import { TextCatalog, textCatalog } from "../textCatalog.ts";
import type { ReportTextsData } from "./reportTextsData.ts";
import { reportTextsShape } from "./reportTextsValues.ts";

export class ReportTexts {
  // 私有构造器：纯静态类禁止实例化——没有任何实例构造路径，v8 函数计数恒为未执行。
  /* v8 ignore next */
  private constructor() {}

  /** 取已校验数据（首次读盘并校验；复用统一缓存的失败语义）。 */
  public static load(): ReportTextsData {
    return textCatalog.load(
      'report-texts',
      reportTextsShape,
      bootstrapTexts.get('reportTexts.shapeHint'),
    );
  }

  /** 沙箱后端能力表文案。 */
  public static sandboxCapability(
    key: SandboxCapabilityTextKey,
    values: Record<string, string> = {},
  ): string {
    return TextCatalog.replace(ReportTexts.load().sandboxCapability[key], values);
  }

  /** 工作区信任报告文案。 */
  public static workspaceTrust(
    key: WorkspaceTrustTextKey,
    values: Record<string, string> = {},
  ): string {
    return TextCatalog.replace(ReportTexts.load().workspaceTrust[key], values);
  }

  /** 模型能力卡文案。 */
  public static modelProbe(key: ModelProbeTextKey, values: Record<string, string> = {}): string {
    return TextCatalog.replace(ReportTexts.load().modelProbe[key], values);
  }
}
