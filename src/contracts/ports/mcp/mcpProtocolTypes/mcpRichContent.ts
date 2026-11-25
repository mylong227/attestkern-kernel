
/**
 * @beta
 * MCP **非文本**内容块（图 / 音 / 资源链接 / 内嵌资源 / 未知形状）的保真转述（G10/T3，2026-10-03）。
 *
 * ## 为什么要有它
 *
 * 适配器原先把**一切非文本块**收敛成 `{type:'text', text:''}`——即**静默丢块**：远端返回一张图或一个
 * 资源链接，模型侧只看到一段空白，且无从知道"那里本来有东西"。
 *
 * ## 口径
 *
 *  - `text`：该块的**文本化转述**（例如 `[图片 image/png，base64 1.2 KB]` 或资源链接的 URI）。
 *    它保证"只吃文本"的上游（网关 → 工具结果 → 模型）至少**看得见**块的存在与类型；
 *    与 {@link McpTextContent} 一样都有 `text` 字段 ⇒ 既有 `content.map(c => c.text)` 调用点零改动。
 *  - `raw`：**原始块**原样保留（能处理富内容的调用方不必回头再问一次远端）。
 *  - `type`：`unknown` 表示形状超出本仓建模范围——仍然转述为 JSON 摘要，**绝不塌成空串**。
 */
export interface McpRichContent {
  /** 块类型（`unknown` ＝ 形状未建模，仍以 JSON 摘要转述）。 */
  readonly type: 'image' | 'audio' | 'resource_link' | 'resource' | 'unknown';
  /** 该块的文本化转述（供只吃文本的上游；保证非空）。 */
  readonly text: string;
  /** 原始块（保真保留，供能处理富内容的调用方）。 */
  readonly raw: unknown;
}
