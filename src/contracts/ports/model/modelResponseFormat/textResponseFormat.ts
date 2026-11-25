
/**
 * 结构化输出的**请求侧契约**（2026-10-11，目标项「结构化输出（JSON Schema）」）。
 *
 * ## 为什么要有它
 *
 * 此前 `ModelRequest` 只有 messages/tools/reasoningEffort/temperature/signal —— **完全没有**
 * 结构化输出的位置 ⇒ 五条通路（openai 兼容 / responses / anthropic / llama.cpp(Ollama) / mock）
 * 一律**零支持**，而"让模型吐 JSON"只能靠提示词里写"请只输出 JSON"，再由调用方 `JSON.parse` 撞运气。
 * 这不是能力缺失的登记问题，是**契约缺字段**。
 *
 * ## 三家上游的形态差异（本契约必须能表达，且适配器各自落到正确位置）
 *
 * | 上游 | 落点 |
 * | --- | --- |
 * | OpenAI Chat Completions 兼容 | `response_format: {type:'json_schema', json_schema:{name, schema, strict}}` / `{type:'json_object'}` |
 * | OpenAI Responses API | `text: {format: {type:'json_schema', name, schema, strict}}` / `{type:'json_object'}` |
 * | Anthropic Messages | **无原生字段** ⇒ 用「单工具强制」等价实现：注入一个 input_schema=schema 的工具 + `tool_choice:{type:'tool',name}` |
 * | Ollama（llama.cpp 通路） | `format: <schema>`（Ollama ≥0.5）/ `format: 'json'` |
 *
 * 故契约只描述**意图**（要不要 JSON、有没有 schema、要不要严格模式），落点由各适配器决定 ——
 * 这正是六边形架构该有的分工。
 */

/** 文本输出（默认；等价于不声明 `responseFormat`）。 */
export interface TextResponseFormat {
  readonly kind: 'text';
}
