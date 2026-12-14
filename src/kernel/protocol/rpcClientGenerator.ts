import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import type { RpcFieldSchema } from '../../contracts/ports/protocol/rpcFieldSchema.ts';
import type { RpcValidationLimits } from '../../contracts/ports/protocol/rpcProtocol.ts';
import { RpcProtocolSchema } from './rpcProtocolSchema.ts';

/** 从协议 schema 生成 TypeScript 调用类型与 Markdown 方法表。 */
export class RpcClientGenerator {
  private readonly limits: RpcValidationLimits;

  /**
   * @param schema 已校验的协议 schema。
   */
  public constructor(private readonly schema: RpcProtocolSchema) {
    this.limits = schema.limits();
  }

  /**
   * 生成无运行时依赖的 TypeScript 调用面。
   * @returns 可直接写入仓库的生成物。
   */
  public generateTs(): string {
    const methods = this.schema.snapshot().methods;
    const budget = { nodes: 0 };
    const entries = methods
      .map((method) =>
        [
          `  ${JSON.stringify(method.name)}: {`,
          `    params: ${this.objectType(method.params, 0, budget)};`,
          `    result: ${this.objectType(method.result, 0, budget)};`,
          `  };`,
        ].join('\n'),
      )
      .join('\n');
    return [
      '// Generated from RpcProtocol. Do not edit by hand.',
      'export interface RpcCallMap {',
      entries,
      '}',
      '',
      'export type RpcMethod = keyof RpcCallMap;',
      'export type RpcParamsOf<M extends RpcMethod> = RpcCallMap[M][\'params\'];',
      'export type RpcResultOf<M extends RpcMethod> = RpcCallMap[M][\'result\'];',
      '',
    ].join('\n');
  }

  /**
   * 生成协议文档表。
   * @returns Markdown 文本。
   */
  public generateDocs(): string {
    const rows = this.schema.snapshot().methods.map((method) => {
      const params = Object.keys(method.params).join(', ') || '-';
      const result = Object.keys(method.result).join(', ') || 'unknown';
      const stream = method.stream?.event ?? '-';
      const deprecated = method.deprecated ?? '-';
      return `| \`${method.name}\` | \`${method.owner}\` | ${params} | ${result} | ${stream} | ${deprecated} |`;
    });
    return [
      `# RPC Protocol v${String(this.schema.snapshot().version)}`,
      '',
      '| Method | Owner | Params | Result | Stream | Deprecated |',
      '| --- | --- | --- | --- | --- | --- |',
      ...rows,
      '',
    ].join('\n');
  }

  /** 将字段表生成为 TS 对象类型。 */
  private objectType(
    fields: Readonly<Record<string, RpcFieldSchema>>,
    depth: number,
    budget: { nodes: number },
  ): string {
    const entries = Object.entries(fields);
    if (entries.length === 0) return 'Record<string, unknown>';
    return `{ ${entries
      .map(([name, field]) =>
        `${JSON.stringify(name)}${field.required === true ? '' : '?'}: ${this.fieldType(field, depth, budget)}`)
      .join('; ')} }`;
  }

  /** 将字段 schema 生成为 TS 类型。 */
  private fieldType(
    field: RpcFieldSchema,
    depth: number,
    budget: { nodes: number },
  ): string {
    budget.nodes += 1;
    if (depth > this.limits.maxDepth) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `RPC schema 嵌套超过 ${String(this.limits.maxDepth)} 层`);
    }
    if (budget.nodes > this.limits.maxNodes) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `RPC schema 节点数超过 ${String(this.limits.maxNodes)}`);
    }
    if (field.enum !== undefined) {
      // 空 enum 与校验侧一致：拒绝一切取值（never），不得回落到基础类型放行。
      return field.enum.length === 0
        ? 'never'
        : field.enum.map((value) => JSON.stringify(value)).join(' | ');
    }
    switch (field.type) {
      case 'string':
        return 'string';
      case 'number':
        return 'number';
      case 'boolean':
        return 'boolean';
      case 'array':
        return `readonly (${field.items === undefined
          ? 'unknown'
          : this.fieldType(field.items, depth + 1, budget)})[]`;
      case 'object':
        return this.objectType(field.properties ?? {}, depth + 1, budget);
      default:
        return 'unknown';
    }
  }
}
