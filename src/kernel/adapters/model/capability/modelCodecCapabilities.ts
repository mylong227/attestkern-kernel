import type { ModelAdapterId } from '../../../../contracts/ports/model/modelAdapterId/modelAdapterId.ts';
import type { ModelCapabilityAxis } from '../../../../contracts/ports/model/capability/modelCapabilityAxis.ts';
import type { ModelCapabilityCell } from '../../../../contracts/ports/model/capability/modelCapabilityCell.ts';
import { MODEL_ENDPOINTS } from '../../../../contracts/ports/model/capability/modelEndpoint.ts';

/**
 * 编解码器层的能力基线：协议 / 端点级事实，与模型版本无关。
 *
 * 每格只记两种状态：`controlled-pass`（带用例标识与日期）或 `unsupported`（带原因）。
 * 这里**不能**出现 `declared` / `real-verified`——编解码器能承载某字段，不等于某个模型版本支持它；
 * 模型版本级证据由 {@link ModelCapabilityMatrix} 的记录单独登记，缺省 `unknown`。
 */
export interface ModelCodecCapabilities {
  readonly adapter: ModelAdapterId;
  readonly endpoint: string;
  readonly cells: Readonly<Partial<Record<ModelCapabilityAxis, ModelCapabilityCell>>>;
}

const VERIFIED_ON = '2027-01-02';
/** 证据：同一业务用例 × 五种协议的合法响应片段，经真实编解码器 + 模拟传输比较归一结果。 */
const PARITY = 'tests/unit/modelSemanticParity.test.ts';

const pass = (note?: string): ModelCapabilityCell => ({
  status: 'controlled-pass',
  evidence: { test: PARITY, at: VERIFIED_ON, ...(note === undefined ? {} : { note }) },
});

const no = (note: string): ModelCapabilityCell => ({ status: 'unsupported', note });

const TRANSPORT: ModelCapabilityCell = pass('取消经 ModelRequestGuard 组合信号透传 fetch；用量到达后取消带用量上抛（重试层保住用量见 tests/unit/modelAdapterHardening.test.ts）');

/**
 * 内置编解码器基线。改动某个格必须同时改动对应测试，并把日期更新为验证当天。
 * `maxContext` 编解码器无从得知，统一留空（由路由条目 `maxContextTokens` 声明）。
 * 流的截断 / 迟到分片 / 畸形帧另见 tests/unit/modelStreamIntegrity.test.ts。
 */
export const MODEL_CODEC_CAPABILITIES: Readonly<Record<ModelAdapterId, ModelCodecCapabilities>> = Object.freeze({
  mock: {
    adapter: 'mock',
    endpoint: MODEL_ENDPOINTS.mock,
    cells: {
      text: pass('固定文本 / 按脚本返回'),
      streaming: no('没有 stream 方法'),
      tools: pass('首个用户回合固定返回一个 shell 调用'),
      multiTool: no('固定只返回一个工具调用'),
      jsonObject: pass('responseFormat 时返回合法 JSON，不走工具脚本'),
      jsonSchema: pass('按 schema 类型给占位值'),
      images: no('不读取 images'),
      files: no('不读取 files'),
      cacheRead: no('不回传缓存用量'),
      cacheWrite: no('不写缓存断点'),
      usage: no('不回传统量'),
      cancellation: no('没有在飞请求可取消'),
    },
  },
  openai: {
    adapter: 'openai',
    endpoint: MODEL_ENDPOINTS.openai,
    cells: {
      text: pass(),
      streaming: pass('SSE；缺终止标记或结束原因即失败，终止后的迟到分片忽略'),
      tools: pass('generate 的 tool_calls 与流式 index / id 槽位分片都归一为可执行调用'),
      multiTool: pass(),
      jsonObject: pass('response_format.type = json_object'),
      jsonSchema: pass('response_format.type = json_schema'),
      images: pass('image_url：url 或 data URL'),
      files: pass('image/* 按 image_url 原生发送；其它文件只注入文件名与 MIME 说明，不发送内容'),
      cacheRead: pass('prompt_tokens_details.cached_tokens / DeepSeek prompt_cache_hit_tokens'),
      cacheWrite: no('协议没有缓存写入字段'),
      usage: pass(),
      cancellation: TRANSPORT,
    },
  },
  anthropic: {
    adapter: 'anthropic',
    endpoint: MODEL_ENDPOINTS.anthropic,
    cells: {
      text: pass(),
      streaming: pass('SSE；缺 message_stop / stop_reason 即失败，message_stop 之后的事件忽略'),
      tools: pass('tool_use 块；流式 input_json_delta 分片拼接'),
      multiTool: pass(),
      jsonObject: pass('没有 response_format；按单工具强制等价实现，结果转回文本'),
      jsonSchema: pass('同上，schema 作为工具 input_schema'),
      images: pass('url 或 base64 image 块'),
      files: pass('image/* 与 PDF document 原生发送；其它文件为文本说明'),
      cacheRead: pass('cache_read_input_tokens'),
      cacheWrite: pass('cache_control 断点，cache_creation_input_tokens 归一到 cacheWritePromptTokens'),
      usage: pass('promptTokens = input + cache_creation + cache_read'),
      cancellation: TRANSPORT,
    },
  },
  responses: {
    adapter: 'responses',
    endpoint: MODEL_ENDPOINTS.responses,
    cells: {
      text: pass(),
      streaming: pass('SSE；缺 response.completed / incomplete / failed 即失败，终态之后的增量忽略'),
      tools: pass('function_call 输出项；参数分片只喂 onToolInput，可执行调用以终态负载为准'),
      multiTool: pass(),
      jsonObject: pass('text.format.type = json_object'),
      jsonSchema: pass('text.format.type = json_schema'),
      images: no('附件不在 input 投影里，只记录 model.responses.attachments_dropped 告警'),
      files: no('同 images'),
      cacheRead: pass('input_tokens_details.cached_tokens'),
      cacheWrite: no('协议没有缓存写入字段'),
      usage: pass(),
      cancellation: TRANSPORT,
    },
  },
  gemini: {
    adapter: 'gemini',
    endpoint: MODEL_ENDPOINTS.gemini,
    cells: {
      text: pass(),
      streaming: pass('SSE（alt=sse）；[DONE] 或带 finishReason 的末帧才算结束，之后只认用量'),
      tools: pass('functionCall 分片；显式 id 的分片合并，缺 id 时合成'),
      multiTool: pass(),
      jsonObject: pass('responseMimeType = application/json'),
      jsonSchema: pass('responseJsonSchema'),
      images: pass('只接受内联 base64；http(s)/file URL 降级为文本说明'),
      files: pass('image/* 与 PDF 内联 base64；其它文件为文本说明'),
      cacheRead: pass('cachedContentTokenCount'),
      cacheWrite: no('适配器不创建 cachedContent'),
      usage: pass(),
      cancellation: TRANSPORT,
    },
  },
  llamacpp: {
    adapter: 'llamacpp',
    endpoint: MODEL_ENDPOINTS.llamacpp,
    cells: {
      text: pass(),
      streaming: pass('NDJSON；缺 done:true 即失败，done 之后的残留行不作为尾帧消费'),
      tools: pass('tool_calls 分片拼接；id 由适配器合成'),
      multiTool: pass(),
      jsonObject: pass('format = "json"'),
      jsonSchema: pass('format = schema'),
      images: pass('只接受 base64；URL 形式跳过并记 debug'),
      files: no('messages 投影不读取 files，附件会被静默丢弃'),
      cacheRead: no('不回传缓存用量'),
      cacheWrite: no('不写缓存'),
      usage: pass('prompt_eval_count / eval_count'),
      cancellation: TRANSPORT,
    },
  },
});
