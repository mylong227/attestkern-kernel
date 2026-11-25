
/**
 * Gemini 原生协议的 wire 类型（只描述本适配器实际读写的字段，避免把整份官方 schema 抄进来）。
 *
 * 单独成文件而不是塞在 `geminiModel.ts`：后者已接近仓库 810 行上限，协议形状与请求/响应
 * 编排是两件事，拆开后两边都更容易审阅（不新增任何运行时逻辑，纯类型）。
 */

/** Gemini 角色（原生协议只有 user / model）。 */
export type GeminiRole = 'user' | 'model';
