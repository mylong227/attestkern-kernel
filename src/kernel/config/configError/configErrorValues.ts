import { BOOLEAN_FIELDS,ENUM_VALUES,NUMBER_FIELDS,STRING_FIELDS } from "../configFieldSpecs.ts";

export const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
export const KNOWN_KEYS: ReadonlySet<string> = new Set<string>([
  ...Object.keys(ENUM_VALUES),
  ...STRING_FIELDS,
  ...NUMBER_FIELDS,
  ...BOOLEAN_FIELDS,
  'mcpServers',
  'elevatedSandbox',
  'longTermMemoryKeyFile',
  'modelRouter',
  'providerKeys',
  'providerKeysDpapi',
  'workspaces',
  'permission',
  'ssrfPolicy',
  // 运维限制段（2026-10-30 数据化）：`limits.http` / `limits.preview` 的超时/连接数/体积上限。
  // 出厂值在 `defaults/limits.json`；本键只承载用户覆盖。
  'limits',
  'providerPresets',
  'evolutionRlvr',
  'skills',
  'capability',
  // decisionEngine 段（Laya 战略线）：本地 System-1 类型化决策。此前该 key **不在白名单**，
  // 也没有 `FileConfig` 字段 ⇒ 写进 omniharness.json 会被「未知配置项」直接拒绝（无用户面入口），
  // 只能编程注入；而编程注入的部署里 mode 从没被打开过 ⇒ 引擎恒不构造。这一段补齐配置面。
  'decisionEngine',
  // media 段（M22 迁回）：ffmpeg/ffprobe 显式路径等（`MediaAnalysisConfig`）。
  'media',
  // 插话词表段（2026-11-07 配置化）：打断词 / 关联词 / 确认句正则 / 停用词 / 判定旋钮。
  // 出厂词表在 `defaults/interjection.json`；本键只承载用户覆盖（逐键替换，缺省回落出厂值）。
  'interjection',
  // 校准自主性段（M45）：共形风险控制的 α 预算与最小校准量。缺省 off（放权是风险面）。
  'calibratedAutonomy',
  // 检索供给段（M60）：推入式会话历史检索供给。缺省 off（新增注意力面，显式开启）。
  'retrievalContext',
  // 语义召回段（M61）：嵌入适配器构造开关。缺省 off（可选依赖 + 本地 ONNX 权重，显式开启）。
  'semanticRecall',
  // 上下文工程策略段（M63）：降档阶梯声明式面。缺省两级全关（当前行为显式快照）。
  'contextPolicy',
  // 确定性读缓存段（M56 文件面补齐，alpha.21）：此前只有编程入口。
  'toolCache',
  // 能力数据流防火墙段（M59 文件面补齐，alpha.21）：此前只有编程入口。
  'capflow',
  // 2026-11-11 审计 P1：`rbac` / `plugin` 在 FileConfig **声明**、两侧校验器**注册**、
  // 组合根与信任闸**消费**，却唯独不在 KNOWN_KEYS——文件层白名单把它们当未知键整体
  // 拒绝（「声明支持、校验拒绝」，与 plan/llamacpp 同型事故复发）。
  'rbac',
  'plugin',
]);
export const LEGAL_KEY_HINT_LIMIT = 12;
export const SANDBOX_STRENGTH: Readonly<Record<string, number>> = {
  passthrough: 0,
  policy: 1,
  restricted: 2,
  'windows-native': 3,
  landlock: 3,
  seatbelt: 3,
  bwrap: 3,
  unshare: 3,
  'wsl-bwrap': 3,
  container: 3,
};
export const ENV_MAP: Readonly<Record<string, string>> = {
  OMNIHARNESS_MODEL_ADAPTER: 'modelAdapter',
  OMNIHARNESS_BASE_URL: 'baseUrl',
  OMNIHARNESS_API_KEY: 'apiKey',
  OMNIHARNESS_MODEL: 'model',
  OMNIHARNESS_STORAGE_ADAPTER: 'storageAdapter',
  OMNIHARNESS_STORAGE_DIR: 'storageDir',
  OMNIHARNESS_APPROVAL: 'approval',
  OMNIHARNESS_REASONING: 'reasoning',
  OMNIHARNESS_SANDBOX: 'sandbox',
  OMNIHARNESS_ESCALATION: 'escalation',
  OMNIHARNESS_ELEVATED_SANDBOX: 'elevatedSandbox',
  OMNIHARNESS_WORKSPACE: 'workspace',
  OMNIHARNESS_MAX_STEPS: 'maxSteps',
};
