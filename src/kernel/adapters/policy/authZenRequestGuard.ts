import type { AuthZenRequest } from '../../../contracts/ports/security/authzen/authZenRequest.ts';

/**
 * AuthZEN 请求形状守卫：四元组必须完整、标识非空、时间可解析。
 *
 * 属性缺失属于「属性缺失专项」——守卫拒绝后 floor 组合器直接 fail-closed，
 * 不调用任何 PDP，避免 PDP 用宿主默认值脑补安全上下文。
 */
export class AuthZenRequestGuard {
  /** 返回问题列表；空数组表示请求形状合法。 */
  public static inspect(request: AuthZenRequest): readonly string[] {
    const problems: string[] = [];
    if (typeof request?.subject?.id !== 'string' || request.subject.id.trim() === '') {
      problems.push('subject.id 缺失');
    }
    if (!Array.isArray(request?.subject?.roles)) {
      problems.push('subject.roles 必须为数组');
    }
    if (typeof request?.action?.name !== 'string' || request.action.name.trim() === '') {
      problems.push('action.name 缺失');
    }
    if (typeof request?.resource?.type !== 'string' || request.resource.type.trim() === '') {
      problems.push('resource.type 缺失');
    }
    if (typeof request?.resource?.id !== 'string') {
      problems.push('resource.id 缺失');
    }
    if (typeof request?.context?.timestamp !== 'string' || !Number.isFinite(Date.parse(request.context.timestamp))) {
      problems.push('context.timestamp 缺失或非法');
    }
    return problems;
  }
}
