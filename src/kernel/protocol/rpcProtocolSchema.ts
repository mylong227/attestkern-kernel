import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import type { RpcFieldSchema } from '../../contracts/ports/protocol/rpcFieldSchema.ts';
import type { RpcMethodSchema } from '../../contracts/ports/protocol/rpcMethodSchema.ts';
import type {
  RpcProtocol,
  RpcProtocolSchemaOptions,
  RpcValidationLimits,
} from '../../contracts/ports/protocol/rpcProtocol.ts';
import type { RpcValidationIssue } from '../../contracts/ports/protocol/rpcValidationIssue.ts';
import { builtinDefaults } from '../util/api/defaults.ts';
import { Shape } from '../../foundation/shape/shape.ts';
import type { RpcValidationCursor } from './rpcProtocolSchema/rpcValidationCursor.ts';

/** RPC 协议 schema 的唯一校验器：递归校验参数、必填、枚举、格式与资源边界。 */
export class RpcProtocolSchema {
  private static readonly ISO_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))$/u;
  private static readonly LIMITS_SHAPE = Shape.objectOf({
    maxDepth: Shape.isInteger,
    maxNodes: Shape.isInteger,
    maxArrayItems: Shape.isInteger,
  });
  private static readonly DEFAULT_LIMITS = RpcProtocolSchema.parseLimits(
    builtinDefaults.json('rpc-protocol-limits'),
  );
  private readonly methodsByName: ReadonlyMap<string, RpcMethodSchema>;
  private readonly validationLimits: RpcValidationLimits;

  /**
   * @param protocol 版本化协议清单。
   * @param options 可覆盖的递归与数组资源上限。
   * @throws AttestError 协议版本、方法名或资源上限非法时抛出。
   */
  public constructor(
    private readonly protocol: RpcProtocol,
    options: RpcProtocolSchemaOptions = {},
  ) {
    if (!Number.isInteger(protocol.version) || protocol.version < 1) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, 'RPC protocol version must be a positive integer');
    }
    this.validationLimits = options.limits ?? RpcProtocolSchema.DEFAULT_LIMITS;
    RpcProtocolSchema.parseLimits(this.validationLimits);
    const methods = new Map<string, RpcMethodSchema>();
    for (const method of protocol.methods) {
      if (method.name === '' || methods.has(method.name)) {
        throw new AttestError(ErrorCode.INVALID_ARGUMENT, `Duplicate or empty RPC method: ${method.name}`);
      }
      methods.set(method.name, method);
    }
    this.methodsByName = methods;
  }

  /** 原始协议快照。 */
  public snapshot(): RpcProtocol {
    return this.protocol;
  }

  /** 生效资源上限。 */
  public limits(): RpcValidationLimits {
    return { ...this.validationLimits };
  }

  /** 方法名清单（保持协议顺序）。 */
  public names(): readonly string[] {
    return this.protocol.methods.map((method) => method.name);
  }

  /** 按名称取方法 schema。 */
  public method(name: string): RpcMethodSchema | undefined {
    return this.methodsByName.get(name);
  }

  /**
   * 校验一个方法调用参数。
   * @param method 方法名。
   * @param params 原始参数（undefined/null 视为空对象）。
   * @returns 首个问题；通过时为 null。未知方法返回 METHOD_NOT_FOUND 问题。
   */
  public validate(method: string, params: unknown): RpcValidationIssue | null {
    const schema = this.methodsByName.get(method);
    if (schema === undefined) {
      return { path: 'method', message: `未知 RPC 方法：${method}` };
    }
    const value = params === undefined || params === null ? {} : params;
    if (!Shape.isObject(value)) {
      return { path: 'params', message: '必须是对象' };
    }
    return this.validateObject(schema.params, value, {
      path: 'params',
      depth: 0,
      budget: { nodes: 0 },
      additional: true,
    });
  }

  /**
   * 校验并在失败时抛稳定错误码。
   * @param method 方法名。
   * @param params 原始参数。
   */
  public assertValid(method: string, params: unknown): void {
    const issue = this.validate(method, params);
    if (issue !== null) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `${issue.path}: ${issue.message}`);
    }
  }

  /** 递归校验对象字段。 */
  private validateObject(
    fields: Readonly<Record<string, RpcFieldSchema>>,
    value: Record<string, unknown>,
    cursor: RpcValidationCursor,
  ): RpcValidationIssue | null {
    for (const [name, field] of Object.entries(fields)) {
      const fieldValue = value[name];
      if (fieldValue === undefined) {
        if (field.required === true) {
          return { path: `${cursor.path}.${name}`, message: '必填字段缺失' };
        }
        continue;
      }
      const issue = this.validateField(field, fieldValue, {
        ...cursor,
        path: `${cursor.path}.${name}`,
        depth: cursor.depth + 1,
      });
      if (issue !== null) return issue;
    }
    if (!cursor.additional) {
      for (const name of Object.keys(value)) {
        if (!Object.hasOwn(fields, name)) {
          return { path: `${cursor.path}.${name}`, message: '不允许的扩展字段' };
        }
      }
    }
    return null;
  }

  /** 递归校验单字段。 */
  private validateField(
    field: RpcFieldSchema,
    value: unknown,
    cursor: RpcValidationCursor,
  ): RpcValidationIssue | null {
    cursor.budget.nodes += 1;
    if (cursor.depth > this.validationLimits.maxDepth) {
      return { path: cursor.path, message: `嵌套深度超过 ${String(this.validationLimits.maxDepth)}` };
    }
    if (cursor.budget.nodes > this.validationLimits.maxNodes) {
      return { path: cursor.path, message: `节点数超过 ${String(this.validationLimits.maxNodes)}` };
    }
    if (field.enum !== undefined && !field.enum.includes(value as string | number | boolean)) {
      return { path: cursor.path, message: `必须是枚举值之一：${field.enum.map(String).join(', ')}` };
    }
    switch (field.type) {
      case 'string':
        if (!Shape.isString(value)) return { path: cursor.path, message: '必须是 string' };
        return this.validateStringFormat(field, value, cursor);
      case 'number':
        return Shape.isNumber(value) ? null : { path: cursor.path, message: '必须是 number' };
      case 'boolean':
        return Shape.isBoolean(value) ? null : { path: cursor.path, message: '必须是 boolean' };
      case 'array':
        return this.validateArray(field, value, cursor);
      case 'object':
        return this.validateNestedObject(field, value, cursor);
      default:
        return { path: cursor.path, message: `未知字段类型：${String(field.type)}` };
    }
  }

  /** 数组元素递归校验。 */
  private validateArray(
    field: RpcFieldSchema,
    value: unknown,
    cursor: RpcValidationCursor,
  ): RpcValidationIssue | null {
    if (!Array.isArray(value)) return { path: cursor.path, message: '必须是 array' };
    if (value.length > this.validationLimits.maxArrayItems) {
      return { path: cursor.path, message: `数组长度超过 ${String(this.validationLimits.maxArrayItems)}` };
    }
    if (field.items === undefined) return null;
    for (let index = 0; index < value.length; index += 1) {
      const issue = this.validateField(field.items, value[index], {
        ...cursor,
        path: `${cursor.path}[${String(index)}]`,
        depth: cursor.depth + 1,
      });
      if (issue !== null) return issue;
    }
    return null;
  }

  /** 嵌套对象校验。 */
  private validateNestedObject(
    field: RpcFieldSchema,
    value: unknown,
    cursor: RpcValidationCursor,
  ): RpcValidationIssue | null {
    if (!Shape.isObject(value)) return { path: cursor.path, message: '必须是 object' };
    return this.validateObject(field.properties ?? {}, value, {
      ...cursor,
      additional: field.additionalProperties ?? true,
    });
  }

  /** 字符串语义格式校验。 */
  private validateStringFormat(
    field: RpcFieldSchema,
    value: string,
    cursor: RpcValidationCursor,
  ): RpcValidationIssue | null {
    switch (field.format) {
      case undefined:
        return null;
      case 'path':
        return this.validatePath(value, cursor.path);
      case 'id':
        return /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/u.test(value)
          ? null
          : { path: cursor.path, message: '必须是稳定 id' };
      case 'iso-time':
        return RpcProtocolSchema.isIsoTime(value)
          ? null
          : { path: cursor.path, message: '必须是 ISO 时间' };
      case 'sha256':
        return /^(?:sha256:)?[a-f0-9]{64}$/iu.test(value)
          ? null
          : { path: cursor.path, message: '必须是 SHA-256' };
      case 'url':
        return this.validateUrl(value, cursor.path);
      default:
        return { path: cursor.path, message: `未知字符串格式：${String(field.format)}` };
    }
  }

  /** 严格 ISO 8601 日期时间校验。 */
  private static isIsoTime(value: string): boolean {
    const match = RpcProtocolSchema.ISO_TIME.exec(value);
    if (match === null) return false;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = Number(match[6]);
    const millisecond = Number((match[7] ?? '').padEnd(3, '0').slice(0, 3));
    const offsetHour = Number(match[10] ?? '0');
    const offsetMinute = Number(match[11] ?? '0');
    if (
      month < 1 || month > 12 ||
      hour > 23 || minute > 59 || second > 59 ||
      offsetHour > 23 || offsetMinute > 59
    ) return false;
    const calendar = new Date(0);
    calendar.setUTCFullYear(year, month - 1, day);
    calendar.setUTCHours(hour, minute, second, millisecond);
    return calendar.getUTCFullYear() === year
      && calendar.getUTCMonth() === month - 1
      && calendar.getUTCDate() === day;
  }

  /** 工作区相对路径校验。 */
  private validatePath(value: string, path: string): RpcValidationIssue | null {
    const normalized = value.replace(/\\/gu, '/');
    if (
      normalized === ''
      || normalized.startsWith('/')
      || /^[A-Za-z]:/u.test(normalized)
      || normalized.includes('\u0000')
    ) {
      return { path, message: '必须是工作区相对路径' };
    }
    if (normalized.split('/').includes('..')) {
      return { path, message: '路径不得越过工作区' };
    }
    return null;
  }

  /** HTTP(S) URL 校验。 */
  private validateUrl(value: string, path: string): RpcValidationIssue | null {
    try {
      const parsed = new URL(value);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:'
        ? null
        : { path, message: '必须是 http(s) URL' };
    } catch {
      return { path, message: '必须是 http(s) URL' };
    }
  }

  /** 解析并校验资源上限。 */
  private static parseLimits(raw: unknown): RpcValidationLimits {
    if (!RpcProtocolSchema.LIMITS_SHAPE(raw)) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, 'RPC 资源上限结构非法');
    }
    if (raw.maxDepth < 1 || raw.maxNodes < 1 || raw.maxArrayItems < 1) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, 'RPC 资源上限必须是正整数');
    }
    return { maxDepth: raw.maxDepth, maxNodes: raw.maxNodes, maxArrayItems: raw.maxArrayItems };
  }
}
