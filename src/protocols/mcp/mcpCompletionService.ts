import type { McpCompletionPort } from '../../contracts/ports/mcp/mcpServerOptions/mcpCompletionPort.ts';
import { Shape } from '../../foundation/shape/shape.ts';
import { McpError } from './mcpError.ts';
import { McpProtocol } from './mcpProtocol.ts';

/** 补全请求只把引用、当前参数与已填写的字符串参数传给宿主。 */
export class McpCompletionService {
  public constructor(private readonly port: McpCompletionPort) {}

  public async complete(params: Record<string, unknown>) {
    const ref = this.reference(params['ref']);
    const arg = params['argument'];
    const context = params['context'];
    const args = Shape.isObject(context) ? context['arguments'] : undefined;
    if (!Shape.isObject(arg) || !Shape.isString(arg['name']) || !arg['name'] || !Shape.isString(arg['value']) ||
        (context !== undefined && !Shape.isObject(context)) ||
        (args !== undefined && !Shape.recordOf(Shape.isString)(args))) {
      throw new McpError(McpProtocol.ERROR_INVALID_PARAMS, '补全参数或上下文无效');
    }
    const result = await this.port.complete({
      ref, argument: { name: arg['name'], value: arg['value'] },
      ...(args === undefined ? {} : { context: { arguments: args } }),
    });
    if (!Array.isArray(result.values) || result.values.length > 100 || !result.values.every(Shape.isString) ||
        (result.total !== undefined && (!Number.isSafeInteger(result.total) || result.total < result.values.length)) ||
        (result.hasMore !== undefined && typeof result.hasMore !== 'boolean')) {
      throw new McpError(McpProtocol.ERROR_INTERNAL, '补全后端返回了无效候选项');
    }
    return { completion: { values: result.values, total: result.total, hasMore: result.hasMore } };
  }

  private reference(value: unknown): Parameters<McpCompletionPort['complete']>[0]['ref'] {
    if (Shape.isObject(value)) {
      if (value['type'] === 'ref/prompt' && Shape.isString(value['name']) && value['name']) {
        return { type: 'ref/prompt', name: value['name'] };
      }
      if (value['type'] === 'ref/resource' && Shape.isString(value['uri']) && value['uri']) {
        return { type: 'ref/resource', uri: value['uri'] };
      }
    }
    throw new McpError(McpProtocol.ERROR_INVALID_PARAMS, '补全引用无效');
  }
}
