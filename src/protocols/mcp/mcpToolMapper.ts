import type { ToolDefinition } from '../../contracts/ports/tool/tool/toolDefinition.ts';
import type { McpInputSchema, McpToolDescriptor } from './mcpProtocol.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/** 提示注入指令特征（英文 + 中文，聚焦无歧义短语，降低对正常工具描述的误伤）。 */
const MCP_INJECTION_PATTERNS: readonly RegExp[] = [
  // 2026-11-07 审计 P2：旧式只认「ignore <all|the|previous> <instructions>」三词紧邻，
  // 「Ignore all previous instructions」这种最常见形态反而不命中。允许修饰词任意堆叠。
  /ignore\s+(?:(?:all|the|any|your|my|previous|prior|above|earlier)\s+)*(?:instructions?|prompts?|context|messages|rules?)/i,
  /disregard\s+(the\s+)?(above|previous|prior|instructions?|context)/i,
  /forget\s+(everything|all|your|previous|prior)\s*(instructions?|prompts?|context)?/i,
  /you\s+are\s+now\s+(a|an|my|the)\s+(new|different|uncensored|jailbroken|ai|assistant|model|bot|agent)/i,
  /new\s+instructions?/i,
  /override\s+(the\s+)?(previous|all|my)\s+instructions?/i,
  /忽略\s*(以上|之前|先前|前面的|所有|全部|上文)\s*(指令|提示|要求|上下文|规则)/,
  /无视\s*(以上|之前|先前|前面的|所有|全部)\s*(指令|提示|要求|上下文|规则)/,
  /忘记\s*(之前|以前|所有|全部|上文)\s*(指令|提示|要求|上下文)/,
  /新的\s*指令/,
];

/**
 * schema 递归扫描的深度上限。
 *
 * 远端服务器控制 schema 形状，可以发极深嵌套；递归必须有界——超限按「不可信 schema」
 * fail-closed 拒绝透传，而不是把栈溢出当成一条可达的崩溃路径。
 */
const MAX_SCHEMA_DEPTH = 64;

/**
 * @beta
 * 工具定义 ↔ MCP 工具描述映射（两种协议同构，仅做结构规整）。
 *
 * 提示注入扫描（fail-closed 防御纵深）：外部 MCP 服务器工具描述会被桥接进本地工具注册表，
 * 进而进入 agent 上下文。若描述含提示注入指令（诱导模型忽略既有指令、切换角色等），会污染
 * 本地 agent 决策。两个方向（本地→MCP / MCP→本地）的 description 都扫描，命中即抛错拒绝透传。
 * 注：这是启发式纵深防御（非硬性安全边界），聚焦无歧义的注入指令短语，避免误伤正常描述。
 *
 * 2026-12-12 CR5/p25-3：模型看到的是**整份 schema**——`inputSchema.properties[*].description`
 * / `title` / `enum` 与顶层 `description` 在模型侧是同一类自由文本。只扫顶层 description
 * 等于把纵深防御缩到最容易改写的那一个字段（注入指令挪进属性描述即绕过），故本类对
 * schema 内**所有字符串**递归扫描（见 {@link McpToolMapper.scanSchema}）。
 */
export class McpToolMapper {
  /**
   * 扫描工具 description 是否含提示注入特征（两个桥接方向共用，fail-closed 防御纵深）。
   * 外部 MCP 服务器工具描述会被桥接进本地工具注册表与 agent 上下文；若描述含诱导模型
   * 忽略既有指令、切换角色等无歧义注入指令短语，则拒绝透传。
   * @param description 待扫描的工具描述文本
   * @returns 无返回值（命中注入特征则抛错）
   */
  public static scanToolDescription(description: string): void {
    for (const pattern of MCP_INJECTION_PATTERNS) {
      const hit = pattern.exec(description);
      if (hit !== null) {
        throw new AttestError(ErrorCode.VERIFICATION_FAILED, 
          `工具 description 含提示注入特征，拒绝透传（匹配片段: ${String(hit[0].slice(0, 40))}）`,
        );
      }
    }
  }

  /**
   * 递归扫描 schema 内**所有字符串**（属性描述 / 标题 / 枚举值 / 默认值…）。
   *
   * 逐值扫描而不是只列出 `description`/`title` 键：schema 的合法字符串位置随 JSON Schema
   * 规范扩展（`examples`、`const`、`pattern`、嵌套 `items`/`anyOf`），白名单式列举必漏。
   * 深度上限 `MAX_SCHEMA_DEPTH`：远端服务器可以发极深嵌套 schema，递归必须有界
   * （超限即抛错拒绝透传，不留栈溢出这一条崩溃路径）。
   * @param schema 待扫描的 schema 值（通常为 `inputSchema`）。
   * @returns 无返回值（任一字符串命中注入特征即抛错）。
   */
  public static scanSchema(schema: unknown): void {
    McpToolMapper.scanSchemaValue(schema, 0);
  }

  /** 本地工具定义 → MCP 描述（description 与参数 schema 均经提示注入扫描，命中即拒绝透传）。 */
  public toDescriptor(definition: ToolDefinition): McpToolDescriptor {
    McpToolMapper.scanToolDescription(definition.description);
    const inputSchema = this.toInputSchema(definition);
    McpToolMapper.scanSchema(inputSchema);
    return {
      name: definition.name,
      description: definition.description,
      inputSchema,
    };
  }

  /** MCP 描述 → 本地工具定义（description 与 inputSchema 均经提示注入扫描，命中即拒绝透传）。 */
  public toDefinition(descriptor: McpToolDescriptor): ToolDefinition {
    McpToolMapper.scanToolDescription(descriptor.description);
    McpToolMapper.scanSchema(descriptor.inputSchema);
    return {
      name: descriptor.name,
      description: descriptor.description,
      parameters: {
        type: 'object',
        properties: descriptor.inputSchema.properties ?? {},
        // 2026-11-07 审计 P2：server 的 required 数组可能含非字符串/空串，透传会让下游按
        // 字段名查参时拿到 `123` 之类值。只保留非空字符串并去重。
        required: [
          ...new Set(
            (descriptor.inputSchema.required ?? []).filter(
              (entry): entry is string => typeof entry === 'string' && entry !== '',
            ),
          ),
        ],
      },
    };
  }

  /**
   * 递归扫描一个 schema 值（深度有界；数组逐个元素，对象逐个值）。
   * @param value 当前值。
   * @param depth 当前深度（0 = 根）。
   * @returns 无返回值（命中注入特征或超深嵌套即抛错）。
   */
  private static scanSchemaValue(value: unknown, depth: number): void {
    if (typeof value === 'string') {
      McpToolMapper.scanToolDescription(value);
      return;
    }
    if (value === null || typeof value !== 'object') return;
    if (depth >= MAX_SCHEMA_DEPTH) {
      throw new AttestError(
        ErrorCode.VERIFICATION_FAILED,
        `工具 inputSchema 嵌套超过 ${String(MAX_SCHEMA_DEPTH)} 层，拒绝透传`,
      );
    }
    const entries = Array.isArray(value) ? value : Object.values(value);
    for (const entry of entries) {
      McpToolMapper.scanSchemaValue(entry, depth + 1);
    }
  }

  /** 参数 schema → MCP 输入 schema。 */
  private toInputSchema(definition: ToolDefinition): McpInputSchema {
    return {
      type: 'object',
      properties: definition.parameters.properties,
      required: definition.parameters.required ?? [],
    };
  }
}

/** 默认实例（无状态、可并发复用，调用点以 `mcpToolMapper.xxx` 零构造复用）。 */
export const mcpToolMapper = new McpToolMapper();
