import { ModelCallError } from '../../../contracts/errors/modelCallError.ts';
import { ErrorMessage } from '../../util/errorMessage.ts';
import type { ModelReadContext } from "./modelResponseShape/modelReadContext.ts";
import type { ModelResponsePayload } from "./modelResponseShape/modelResponsePayload.ts";
export type { ModelReadContext } from "./modelResponseShape/modelReadContext.ts";
export type { ModelResponsePayload } from "./modelResponseShape/modelResponsePayload.ts";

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
  /** 纯静态类：全部入口均为 static，任何路径都不会实例化。 */
  /* v8 ignore next 1 */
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
   * 非 2xx **错误体**的读取上限（R4/p21-4，2026-12-12 CR5）。
   *
   * 错误体只用于诊断摘要（`responseBody` 只留 2000 字符），却曾经用 `response.text()`
   * **无界整读**：坏掉/被劫持/写错的重定向端点返回 500 + 数 GB body（或 Content-Length 早已
   * 声明、正文持续推送）时，进程先 OOM、根本没机会得到一个「请求失败」。错误页常由代理生成、
   * 内容不受模型控制，故攻击面比 2xx 更大。这里读到 64 KiB 即停并取消流（连接可复用）。
   */
  public static readonly MAX_ERROR_BODY_BYTES = 64 * 1024;

  /**
   * 读取并解析 2xx 响应体；JSON 畸形或携带错误信封时抛结构化错误。
   * @param response fetch 返回的 2xx 响应。
   * @param provider 协议/厂商名（错误归因，如 `OpenAI 兼容`）。
   * @param context 读取归因上下文（可选；`timedOutOf` 用于区分读取超时与畸形响应）。
   * @returns 原始文本与解析后的 JSON（unknown，调用方按协议收窄）。
   * @throws ModelCallError 响应体不可读/不是合法 JSON/是错误信封/读取超时（归因矩阵见 readText）。
   */
  public static async read(
    response: Response,
    provider: string,
    context?: ModelReadContext | undefined,
  ): Promise<ModelResponsePayload> {
    const text = await ModelResponseShape.readText(response, provider, context);
    let body: unknown;
    try {
      body = JSON.parse(text) as unknown;
    } catch (error) {
      throw ModelResponseShape.malformed(
        provider,
        `响应体不是合法 JSON（${String(ErrorMessage.of(error))}）`,
        text,
      );
    }
    const envelope = ModelResponseShape.errorEnvelopeOf(body);
    if (envelope !== undefined) {
      throw ModelResponseShape.malformed(provider, `HTTP 200 携带错误信封：${String(envelope)}`, text);
    }
    return { body, text };
  }

  /**
   * 有界读取响应文本：边读边计字节，超限立即中止并**取消底层流**（不再调用 `response.text()`）。
   *
   * R3-U7 归因矩阵（读取期失败的三档，不再一律归成「2xx 畸形响应」）：
   *  - 超限 ⇒ malformed（status 200 / 不可重试，响应体已超形状守卫允许的规模）；
   *  - 空闲超时（`context.timedOutOf()`）⇒ status 504 / **可重试**（重放可能成功）；
   *  - 中止/取消（AbortError）⇒ 原样上抛（取消不是失败，上层按取消收尾）；
   *  - 其余读取层错误（对端重置等）⇒ malformed（不可重试）。
   *
   * R4/p21-4：任何**非正常读完**的出口都在 finally 里 `cancel()` 流。旧实现只
   * `releaseLock()`，超限中止后连接留在「读了一半」的状态——每次畸形 2xx 泄漏一个 socket。
   * @param response 2xx 响应。
   * @param provider 协议/厂商名（错误归因）。
   * @param context 读取归因上下文（可选）。
   * @returns 完整文本。
   * @throws ModelCallError 超过 {@link ModelResponseShape.MAX_RESPONSE_BYTES}、读取超时或读取层失败。
   */
  private static async readText(
    response: Response,
    provider: string,
    context?: ModelReadContext | undefined,
  ): Promise<string> {
    const body = response.body;
    if (body === null) return '';
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    let bytes = 0;
    let finished = false;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) {
          finished = true;
          break;
        }
        bytes += chunk.value.byteLength;
        if (bytes > ModelResponseShape.MAX_RESPONSE_BYTES) {
          throw ModelResponseShape.malformed(
            provider,
            `响应体超过上限 ${String(ModelResponseShape.MAX_RESPONSE_BYTES)} 字节，已中止读取`,
            text,
          );
        }
        text += decoder.decode(chunk.value, { stream: true });
      }
      return text + decoder.decode();
    } catch (error) {
      if (error instanceof ModelCallError) throw error;
      const cause = ErrorMessage.of(error);
      // 读取期**空闲超时**：2xx 已返回，但读取中途连续无数据被守卫中止——可重试，不是畸形响应。
      if (context?.timedOutOf?.() === true) {
        throw new ModelCallError(
          `${String(provider)} 响应体读取超时（连续无数据超过空闲阈值，已中止读取）：${cause}`,
          { status: 504, retryable: true, responseBody: text.slice(0, ModelResponseShape.MAX_BODY_CHARS) },
        );
      }
      // 调用方取消：原样上抛，交由取消分类（CancellationClassifier）处理，不伪装成形状失败。
      if (ModelResponseShape.isAbortLike(error)) throw error;
      // 其余读取层错误（对端重置等）：结构错误（2xx 已返回，重放不会更走运）。
      throw ModelResponseShape.malformed(provider, `响应体读取失败（${cause}）`, text);
    // V8 对 try/finally 生成的合成分支（无独立源码路径），仓库同口径见 core/stepRunner.ts。
    /* v8 ignore next 1 */
    } finally {
      // 非正常读完（超限 / 超时 / 取消 / 对端重置）必须取消流：只 releaseLock 会留下
      // 一个「读了一半」的连接（每次畸形 2xx 泄漏一个 socket）。
      if (!finished) {
        await reader.cancel().catch(() => undefined);
      }
      reader.releaseLock();
    }
  }

  /**
   * 有界读取**非 2xx 错误体**（R4/p21-4）：只取诊断摘要所需的前 {@link MAX_ERROR_BODY_BYTES}
   * 字节，达到上限或读完即取消流；任何读取失败都收敛为已读到的部分（或 `'<unreadable>'`）。
   * @param response 非 2xx 响应。
   * @returns 误体文本（至多 MAX_ERROR_BODY_BYTES 字节；读不到时为 `'<unreadable>'`）。
   */
  public static async drainBounded(response: Response): Promise<string> {
    const body = response.body;
    if (body === null || body === undefined) {
      // 非标准 Response（测试替身/旧 shim 缺 ReadableStream body）：退回 text() 并只留摘要。
      // 真实 fetch 的 Response 恒有 body（空响应为 null），故生产路径仍是有界流读取。
      const fallback = await response.text().catch(() => '');
      return fallback === '' ? '<unreadable>' : fallback.slice(0, ModelResponseShape.MAX_ERROR_BODY_BYTES);
    }
    if (typeof body.getReader !== 'function') {
      return '<unreadable>';
    }
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    let bytes = 0;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) return text + decoder.decode();
        const remaining = ModelResponseShape.MAX_ERROR_BODY_BYTES - bytes;
        if (remaining <= 0) return text;
        const slice = chunk.value.byteLength > remaining ? chunk.value.subarray(0, remaining) : chunk.value;
        bytes += slice.byteLength;
        text += decoder.decode(slice, { stream: true });
      }
    } catch {
      return text === '' ? '<unreadable>' : text;
    // V8 对 try/finally 生成的合成分支（无独立源码路径），仓库同口径见 core/stepRunner.ts。
    /* v8 ignore next 1 */
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }

  /**
   * 错误是否属于「中止/取消」形态（AbortError / TimeoutError）。
   *
   * Node 的 fetch 响应体读取被中止时抛 `DOMException`（name = `AbortError`），它**不**继承
   * `Error`（跨 realm 的 `instanceof` 也不可用），故只按 `name` 判定。
   * @param error 读取层抛出的值。
   * @returns 中止/取消形态时为 true。
   */
  private static isAbortLike(error: unknown): boolean {
    if (typeof error !== 'object' || error === null) return false;
    const name = (error as { name?: unknown }).name;
    return name === 'AbortError' || name === 'TimeoutError';
  }

  /**
   * 断言 `tool_calls[]` 的**元素形状**并展开为对象列表（R4/p21-3）。
   *
   * 缺省 / `null`（端点未返回工具调用）⇒ 空数组；不是数组、或含非对象元素 ⇒ 结构化失败。
   * 旧实现在 `message.tool_calls.map(...)` 里直接取 `call.function.arguments`，端点回
   * `{"tool_calls":[{"id":"a","type":"function"}]}`（缺 `function`）或缺元素时抛**裸 TypeError**，
   * 绕过 `ModelCallError` 的全部结构化归因（status/retryable/responseBody 都没有）。
   * @param raw wire 层 `tool_calls` 字段（unknown）。
   * @param provider 协议/厂商名（错误归因）。
   * @param text 响应体摘要（错误归因）。
   * @returns 元素对象列表（可能为空）。
   * @throws ModelCallError 不是数组或含非对象元素。
   */
  public static toolCallEntriesOf(
    raw: unknown,
    provider: string,
    text: string,
  ): readonly Readonly<Record<string, unknown>>[] {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) {
      throw ModelResponseShape.malformed(provider, `tool_calls 不是数组`, text);
    }
    const entries: Readonly<Record<string, unknown>>[] = [];
    for (const entry of raw as readonly unknown[]) {
      const record = ModelResponseShape.recordOf(entry);
      if (record === undefined) {
        throw ModelResponseShape.malformed(provider, `tool_calls 含非对象元素`, text);
      }
      entries.push(record);
    }
    return entries;
  }

  /**
   * 断言单个工具调用元素携带对象型 `function` 且 `name` 是字符串（R4/p21-3）。
   * @param entry `tool_calls[]` 元素（已由 {@link toolCallEntriesOf} 收窄为对象）。
   * @param provider 协议/厂商名（错误归因）。
   * @param text 响应体摘要（错误归因）。
   * @returns 函数名与原始 `arguments`（形态由调用方按协议窄化）。
   * @throws ModelCallError `function` 缺失/非对象，或 `name` 非字符串。
   */
  public static functionOf(
    entry: Readonly<Record<string, unknown>>,
    provider: string,
    text: string,
  ): { readonly name: string; readonly args: unknown } {
    const fn = ModelResponseShape.recordOf(entry['function']);
    if (fn === undefined) {
      throw ModelResponseShape.malformed(provider, `tool_calls[].function 缺失或不是对象`, text);
    }
    const name = fn['name'];
    if (typeof name !== 'string') {
      throw ModelResponseShape.malformed(provider, `tool_calls[].function.name 不是字符串`, text);
    }
    return { name, args: fn['arguments'] };
  }

  /**
   * 把未知值窄化为**有界**摘要文本（R4/p21-5：替代 `JSON.stringify(body)` 的整份序列化）。
   *
   * 只序列化顶层键名、数组长度与首个元素（截断），不做整份 stringify——响应含长工具参数与
   * 长正文时，整份序列化是「每步一次的固定开销 + 一份临时大字符串的内存尖峰」。
   * @param value 待摘要的响应体。
   * @returns 有界摘要（不超过 {@link MAX_BODY_CHARS}）。
   */
  public static boundedSummary(value: unknown): string {
    const record = ModelResponseShape.recordOf(value);
    if (record === undefined) {
      return typeof value === 'string' ? value.slice(0, ModelResponseShape.MAX_BODY_CHARS) : String(value);
    }
    const parts: string[] = [];
    let size = 0;
    for (const [key, entry] of Object.entries(record)) {
      // 顶层键数本身也必须有界（畸形 body 可以有十万个键）：超预算即停。
      if (size >= ModelResponseShape.MAX_BODY_CHARS) break;
      if (Array.isArray(entry)) {
        const section = `${key}[${String(entry.length)}]`;
        parts.push(section);
        size += section.length;
        const first = entry[0];
        if (first !== undefined && size < ModelResponseShape.MAX_BODY_CHARS) {
          const head = `${key}[0]=${ModelResponseShape.boundedEntryOf(first)}`;
          parts.push(head);
          size += head.length;
        }
        continue;
      }
      if (entry === null || typeof entry !== 'object') {
        // 标量正文同样有界（`text: 'y'.repeat(4000)` 不该整段进摘要）。
        const section = `${key}=${String(entry).slice(0, 200)}`;
        parts.push(section);
        size += section.length;
        continue;
      }
      parts.push(key);
      size += key.length;
    }
    return parts.join(', ').slice(0, ModelResponseShape.MAX_BODY_CHARS);
  }

  /**
   * 数组首元素的**有界**浅摘要（不 `JSON.stringify` 整项，也不递归）。
   *
   * 为什么不能 stringify：数组首项可能是一整段长正文/长工具参数（MB 级），`JSON.stringify(item)`
   * 依旧是「整份序列化 + 临时大字符串」——正是 R4/p21-5 要消除的开销。这里只列一层键名/长度/
   * 标量前 120 字符，且总长有界。
   * @param value 任意值。
   * @returns 摘要文本（有界）。
   */
  private static boundedEntryOf(value: unknown): string {
    const record = ModelResponseShape.recordOf(value);
    if (record === undefined) {
      return typeof value === 'string'
        ? value.slice(0, 200)
        : String(value).slice(0, 200);
    }
    const parts: string[] = [];
    for (const [key, entry] of Object.entries(record)) {
      if (Array.isArray(entry)) {
        parts.push(`${key}[${String(entry.length)}]`);
      } else if (entry !== null && typeof entry === 'object') {
        parts.push(key);
      } else {
        parts.push(`${key}=${String(entry).slice(0, 120)}`);
      }
      if (parts.join(',').length >= 480) break;
    }
    return parts.join(',');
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
      throw ModelResponseShape.malformed(provider, `缺少必填数组字段 ${String(field)}`, text);
    }
    const entries = value as readonly unknown[];
    if (entries.length === 0) {
      throw ModelResponseShape.malformed(provider, `必填数组字段 ${String(field)} 为空数组（空成功不可信）`, text);
    }
    if (!entries.every((entry) => ModelResponseShape.recordOf(entry) !== undefined)) {
      throw ModelResponseShape.malformed(provider, `必填数组字段 ${String(field)} 含非对象元素`, text);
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
      throw ModelResponseShape.malformed(provider, `缺少必填对象字段 ${String(field)}`, text);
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
    return new ModelCallError(`${String(provider)} 响应形状非法：${String(reason)}`, {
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
