import type { AuthZenRequest } from '../../../contracts/ports/security/authzen/authZenRequest.ts';
import type { PolicyFacts } from '../../../contracts/ports/runtime/policy/policyFacts.ts';

/**
 * AuthZEN 四元组 → 内置策略事实表投影。
 *
 * 固定前缀（`subject.*` / `action.*` / `resource.*` / `context.*`）避免四组属性互相覆盖；
 * 属性键使用 `.<key>` 直接拼接，调用方负责属性名合法（与 PolicyFacts 的键约束一致）。
 */
export class AuthZenFactsProjector {
  public static project(request: AuthZenRequest): PolicyFacts {
    const facts: Record<string, string | number | boolean | readonly string[]> = {
      'subject.id': request.subject.id,
      'subject.roles': request.subject.roles,
      'action.name': request.action.name,
      'resource.type': request.resource.type,
      'resource.id': request.resource.id,
      'context.timestamp': request.context.timestamp ?? '',
    };
    if (request.subject.tenant !== undefined) {
      facts['subject.tenant'] = request.subject.tenant;
    }
    AuthZenFactsProjector.copy(facts, 'subject.attr', request.subject.attributes);
    AuthZenFactsProjector.copy(facts, 'action.attr', request.action.attributes);
    AuthZenFactsProjector.copy(facts, 'resource.attr', request.resource.attributes);
    AuthZenFactsProjector.copy(facts, 'context.attr', request.context.attributes);
    return facts;
  }

  private static copy(
    target: Record<string, string | number | boolean | readonly string[]>,
    prefix: string,
    attributes: Readonly<Record<string, string | number | boolean | readonly string[]>> | undefined,
  ): void {
    if (attributes === undefined) return;
    for (const [key, value] of Object.entries(attributes)) {
      target[`${prefix}.${key}`] = value;
    }
  }
}
