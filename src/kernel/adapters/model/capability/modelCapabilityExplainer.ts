import type { ModelCapabilityAxis } from '../../../../contracts/ports/model/capability/modelCapabilityAxis.ts';
import type { ModelCapabilityKey } from '../../../../contracts/ports/model/capability/modelCapabilityKey.ts';
import type { ModelCapabilityRow } from '../../../../contracts/ports/model/capability/modelCapabilityRow.ts';

const FIXES: Readonly<Record<ModelCapabilityAxis, string>> = {
  text: '改用能生成文本的模型',
  streaming: '改用支持流式的模型，或不以流式调用',
  tools: '在路由条目 capabilities 声明 tools（仅当该模型确实支持），或改用声明了 tools 的模型，或不带工具运行',
  multiTool: '改用支持并行工具调用的模型，或把调用拆成多次',
  jsonObject: '在路由条目 capabilities 声明 json-object，或改用支持 JSON 模式输出的模型，或不要求结构化输出',
  jsonSchema: '在路由条目 capabilities 声明 json-schema，或改用支持 JSON Schema 输出的模型，或不要求结构化输出',
  images: '去掉图像附件，或改用能发送图像输入的模型 / 适配器',
  files: '去掉文件附件，或改用能发送文件输入的模型 / 适配器',
  cacheRead: '该轴不作为派发条件，只影响缓存用量统计',
  cacheWrite: '该轴不作为派发条件，只影响缓存写入',
  usage: '该轴不作为派发条件，缺用量时按本地估算记账',
  cancellation: '该轴不作为派发条件',
  maxContext: '缩短输入，或改用上下文窗口更大的模型',
};

/**
 * 能力缺口的可读解释（纯计算）：点名所选模型、缺哪项、可选修复方式。
 * 只有**已知不支持**才算缺口；`unknown` 不阻断派发，但会在 capabilities 里如实露出。
 */
export class ModelCapabilityExplainer {
  // 纯静态工具类：私有构造器只为禁止实例化。
  private constructor() {}

  /** 模型的可读标识：版本名（适配器 / 端点，提供商）。 */
  public static label(key: ModelCapabilityKey): string {
    const provider = key.provider === undefined ? '' : `，提供商 ${key.provider}`;
    return `"${key.model}"（${key.adapter} / ${key.endpoint}${provider}）`;
  }

  /** 请求需要、但该行已知不支持的轴。 */
  public static missing(
    row: ModelCapabilityRow,
    required: readonly ModelCapabilityAxis[],
  ): readonly ModelCapabilityAxis[] {
    return required.filter((axis) => row.cells[axis].status === 'unsupported');
  }

  /** 某个轴的可选修复方式。 */
  public static fix(axis: ModelCapabilityAxis): string {
    return FIXES[axis];
  }

  /** 完整说明：模型、缺口、逐项修复。 */
  public static describe(key: ModelCapabilityKey, missing: readonly ModelCapabilityAxis[]): string {
    const items = missing.map((axis) => `${axis}（${FIXES[axis]}）`).join('；');
    return `模型 ${ModelCapabilityExplainer.label(key)} 缺少必需能力：${items}`;
  }

  /**
   * 任务级检查（EX-01 步骤 4）：一组已配置模型里若没有任何一行能覆盖全部必需能力，给出逐模型说明。
   * 只要有一行覆盖（或没有可识别的模型版本）就不阻断——具体派发时由门禁按选中的模型再核一次。
   * @param rows 已配置模型的矩阵行。
   * @param required 任务需要的轴。
   * @returns 全部候选都缺能力时的说明；否则 undefined。
   */
  public static gapAcross(rows: readonly ModelCapabilityRow[], required: readonly ModelCapabilityAxis[]): string | undefined {
    if (rows.length === 0 || required.length === 0) return undefined;
    const gaps = rows.map((row) => ({ row, missing: ModelCapabilityExplainer.missing(row, required) }));
    if (gaps.some((gap) => gap.missing.length === 0)) return undefined;
    return gaps.map(({ row, missing }) => ModelCapabilityExplainer.describe(row.key, missing)).join('；');
  }
}
