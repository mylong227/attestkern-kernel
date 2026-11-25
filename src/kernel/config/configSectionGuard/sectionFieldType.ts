
/**
 * 配置段守卫组合子（P2-7 收敛）：把「未知 key 拒绝 + 字段类型分派」从手写 typeof 链
 * 收敛为**声明式规格数据 + 单一实现**。
 *
 * 背景：段配置校验器家族（calibratedAutonomy / retrievalContext / semanticRecall /
 * contextPolicy / …）各自手写同一形态的循环——「同逻辑第二份」信号成立后按本仓纪律收敛。
 * 迁移范围：R5 新增的三个校验器（`retrievalContext` / `semanticRecall` / `contextPolicy`）；
 * `calibratedAutonomy` 保持既有实现（其「含未知类」措辞被 M45 判据钉住，迁移属另一工作项）。
 *
 * 错误文案走**通用模板**（`configSectionGuard.*`），最终字符串与迁移前逐字一致
 * （路径即 `{段名}.{子段}.{字段}`），既有测试的 regex 断言不受影响。
 */

/** 字段类型规格（声明式；组合子按 kind 分派校验）。 */
export type SectionFieldType =
  | { readonly kind: 'boolean' }
  | { readonly kind: 'string' }
  | { readonly kind: 'enum'; readonly values: readonly string[] }
  | { readonly kind: 'positiveInt' }
  | { readonly kind: 'openInterval01' }
  | { readonly kind: 'nestedObject'; readonly fields: Readonly<Record<string, SectionFieldType>> };
