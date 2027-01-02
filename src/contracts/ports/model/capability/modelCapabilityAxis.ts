/**
 * 模型能力矩阵的列（EX-01）。协议 / 端点类型 / 提供商 / 模型版本的每个联合标识按这些轴分别记证据。
 * 轴之间互不替代：声明了 tools 不等于 multiTool，读得到缓存不等于写得了缓存，能发图像不等于能发文件。
 */
export const MODEL_CAPABILITY_AXES = [
  'text',
  'streaming',
  'tools',
  'multiTool',
  'jsonObject',
  'jsonSchema',
  'images',
  'files',
  'cacheRead',
  'cacheWrite',
  'usage',
  'cancellation',
  'maxContext',
] as const;

/** 能力轴名称。 */
export type ModelCapabilityAxis = (typeof MODEL_CAPABILITY_AXES)[number];
