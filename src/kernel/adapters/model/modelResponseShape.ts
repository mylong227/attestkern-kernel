import { ModelCallError } from '../../../contracts/errors/modelCallError.ts';
import { ErrorMessage } from '../../util/errorMessage.ts';
import { KernelTexts } from '../../util/kernelTexts.ts';

/** 非流式响应读取结果：解析后的 JSON（unknown）与原始文本（错误摘要用）。 */
export interface ModelResponsePayload {
  /** `JSON.parse` 后的响应体；形状由各协议自行收窄。 */
  readonly body: unknown;
  /** 响应体原始文本（截断后进错误摘要，便于定位畸形来源）。 */
  readonly text: string;
}

/**
 * 非流式模型响应的**形状守卫**（2026-11-08 审计 P0-1）。
 *
 * 为什么必须有它：四个适配器的 `generate()` 收到 2xx 后直接
 * `(await response.json()) as XxxResponse` 再取 `body.choices[0]` / `body.content.filter` /
 * `body.output ?? []` / `body.message`——**完全没有形状校验**。真实网关确实会在 HTTP 200
 * 下返回 `{"error":{"type":"overloaded_error","message":"busy"}}` 或空 `{}`：
 *  - 前者让 `body.choices[0]` 抛裸 `TypeError`（无 status/retryable 分类，重试层无从判断）；
 *  - 后者被 `body.output ?? []` 静默吃成 `{}` **空成功**，上层把「什么都没拿到」当成正常回合。
 *
 * 本类把「读文本 → JSON.parse → 错误信封识别 → 必填字段校验 → 结构化失败」收成单一实现，
 * 四个协议只声明自己的必填字段。畸形数据统一收敛为 `status=200 / retryable=false` 的
 * `ModelCallError`（2xx 已返回，重放不会更走运；响应体摘要便于归因）。
 */
export class ModelResponseShape {
  private constructor() {}

  /** 进错误摘要（`responseBody`）的最大字符数，与 `ModelHttpErrors` 的既有口径一致。 */
  public static readonly MAX_BODY_CHARS = 2000;

  /**
   * 非流式响应体的字节上限（2026-11-10 内存审计）。
   *
   * `response.text()` 会先把整份响应读进字符串；HTTP 200 的错误页/代理注入/被劫持端点
   * 可以返回任意大的 body ⇒ 整读 + JSON.parse 双份内存尖峰。32 MiB 远大于任何真实
   * 模型响应（含长工具参数），超限即按不可重试的结构错误拒绝。
   */
  public static readonly MAX_RESPONSE_BYTES = 32 * 1024 * 1024;

  /**
   * 读取并解析 2xx 响应体；JSON 畸形或携带错误信封时抛结构化错误。
   * @param response fetch 返回的 2xx 响应。
   * @param provider 协议/厂商名（错误归因，如 `OpenAI 兼容`）。
   * @returns 原始文本与解析后的 JSON（unknown，调用方按协议收窄）。
   * @throws ModelCallError 响应体不可读/不是合法 JSON/是错误信封（status=200、retryable=false）。
   */
  public static async read(response: Response, provider: string): Promise<ModelResponsePayload> {
    const text = await ModelResponseShape.readText(response, provider);
    let body: unknown;
    try {
      body = JSON.parse(text) as unknown;
    } catch (error) {
      throw ModelResponseShape.malformed(
        provider,
        KernelTexts.get('modelResponseShape.read.error.1', { arg0: String(ErrorMessage.of(error)) }),
        text,
      );
    }
    const envelope = ModelResponseShape.errorEnvelopeOf(body);
    if (envelope !== undefined) {
      throw ModelResponseShape.malformed(provider, KernelTexts.get('modelResponseShape.read.error.2', { arg0: String(envelope) }), text);
    }
    return { body, text };
  }

  /**
   * 有界读取响应文本：边读边计字节，超限立即中止（不再调用 `response.text()`）。
   * @param response 2xx 响应。
   * @param provider 协议/厂商名（错误归因）。
   * @returns 完整文本。
   * @throws ModelCallError 超过 {@link ModelResponseShape.MAX_RESPONSE_BYTES}。
   */
  private static async readText(response: Response, provider: string): Promise<string> {
    const body = response.body;
    if (body === null) return '';
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    let bytes = 0;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        bytes += chunk.value.byteLength;
        if (bytes > ModelResponseShape.MAX_RESPONSE_BYTES) {
          throw ModelResponseShape.malformed(
            provider,
            KernelTexts.get('modelResponseShape.read.error.3', {
              arg0: String(ModelResponseShape.MAX_RESPONSE_BYTES),
            }),
            text,
          );
        }
        text += decoder.decode(chunk.value, { stream: true });
      }
      return text + decoder.decode();
    } catch (error) {
      if (error instanceof ModelCallError) throw error;
      // 读取层错误（对端重置等）：沿用既有 `'<unreadable>'` 语义，由 JSON.parse 归为畸形响应。
      throw ModelResponseShape.malformed(
        provider,
        KernelTexts.get('modelResponseShape.read.error.1', { arg0: String(ErrorMessage.of(error)) }),
        text,
      );
    } finally {
      reader.releaseLock();
    }
  }

  /**
   * 断言响应体含**非空数组**字段并返回它。
   *
   * 空数组同样判失败：`{"choices":[]}` / `{"content":[]}` / `{"output":[]}` 是「结构合法的
   * 空成功」，而上层会把它当成正常完成输出——这正是审计要求 fail-closed 的形态之一。
   * 数组元素也必须是普通对象：这些协议的数组元素都是块/项，`[null]` 或 `["x"]` 会让
   * 下游逐项取字段时抛裸 TypeError（同样属于「2xx 畸形数据」，必须结构化失败）。
   * @param body `read` 返回的响应体（unknown）。
   * @param field 必填数组字段名（如 `choices`）。
   * @param provider 协议/厂商名（错误归因）。
   * @param text 响应体原始文本（错误摘要）。
   * @returns 该数组字段（只读 unknown 元素，调用方按协议收窄）。
   * @throws ModelCallError 字段缺失、不是数组、为空数组或含非对象元素。
   */
  public static requireArrayField(
    body: unknown,
    field: string,
    provider: string,
    text: string,
  ): readonly unknown[] {
    const record = ModelResponseShape.recordOf(body);
    const value = record === undefined ? undefined : record[field];
    if (!Array.isArray(value)) {
      throw ModelResponseShape.malformed(provider, KernelTexts.get('modelResponseShape.requireArrayField.error.1', { arg0: String(field) }), text);
    }
    const entries = value as readonly unknown[];
    if (entries.length === 0) {
      throw ModelResponseShape.malformed(provider, KernelTexts.get('modelResponseShape.requireArrayField.error.2', { arg0: String(field) }), text);
    }
    if (!entries.every((entry) => ModelResponseShape.recordOf(entry) !== undefined)) {
      throw ModelResponseShape.malformed(provider, KernelTexts.get('modelResponseShape.requireArrayField.error.3', { arg0: String(field) }), text);
    }
    return entries;
  }

  /**
   * 断言响应体含**对象**字段并返回它（用于 `message` 这类非数组必填对象）。
   * @param body `read` 返回的响应体（unknown）。
   * @param field 必填对象字段名（如 `message`）。
   * @param provider 协议/厂商名（错误归因）。
   * @param text 响应体原始文本（错误摘要）。
   * @returns 该对象字段（只读键值表）。
   * @throws ModelCallError 字段缺失或不是普通对象。
   */
  public static requireObjectField(
    body: unknown,
    field: string,
    provider: string,
    text: string,
  ): Readonly<Record<string, unknown>> {
    const record = ModelResponseShape.recordOf(body);
    const value = record === undefined ? undefined : record[field];
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw ModelResponseShape.malformed(provider, KernelTexts.get('modelResponseShape.requireObjectField.error.1', { arg0: String(field) }), text);
    }
    return value as Readonly<Record<string, unknown>>;
  }

  /**
   * 构造与 HTTP 层同口径的结构化错误（2xx 已返回 ⇒ 不可重试）。
   * @param provider 协议/厂商名（错误归因）。
   * @param reason 具体原因（缺字段 / JSON 畸形 / 错误信封）。
   * @param text 响应体原始文本（截断到 {@link ModelResponseShape.MAX_BODY_CHARS}）。
   * @returns `status=200`、`retryable=false`、带响应体摘要的模型调用错误。
   */
  public static malformed(provider: string, reason: string, text: string): ModelCallError {
    return new ModelCallError(KernelTexts.get('modelResponseShape.malformed.result.1', { arg0: String(provider), arg1: String(reason) }), {
      status: 200,
      retryable: false,
      responseBody: text.slice(0, ModelResponseShape.MAX_BODY_CHARS),
    });
  }

  /**
   * 识别 `{"error":{...}}` 错误信封（HTTP 200 下的真实故障形态）。
   * @param body 已解析的响应体。
   * @returns 可读摘要；不是错误信封时为 undefined。
   */
  private static errorEnvelopeOf(body: unknown): string | undefined {
    const record = ModelResponseShape.recordOf(body);
    if (record === undefined) return undefined;
    const error = record['error'];
    if (error === undefined || error === null) return undefined;
    if (typeof error === 'string') return error === '' ? 'error' : error;
    const detail = ModelResponseShape.recordOf(error);
    if (detail === undefined) return 'error';
    const parts: string[] = [];
    const type = detail['type'];
    if (typeof type === 'string' && type !== '') parts.push(type);
    const code = detail['code'];
    if (typeof code === 'string' || typeof code === 'number') parts.push(String(code));
    const message = detail['message'];
    if (typeof message === 'string' && message !== '') parts.push(message);
    return parts.length === 0 ? 'error' : parts.join(' / ');
  }

  /**
   * 把未知值窄化为普通对象（排除 null / 数组 / 标量）。
   * @param value 待窄化的值。
   * @returns 普通对象；不满足时 undefined。
   */
  private static recordOf(value: unknown): Record<string, unknown> | undefined {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
    return value as Record<string, unknown>;
  }
}
