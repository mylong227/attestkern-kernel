import type { AuthZenActor } from './authZenActor.ts';
import type { AuthZenAction } from './authZenAction.ts';
import type { AuthZenResource } from './authZenResource.ts';
import type { AuthZenContext } from './authZenContext.ts';

/**
 * AuthZEN 1.0 策略求值请求：subject / action / resource / context 四元组。
 *
 * 纪律：四元组必须完整——属性缺失属于**属性缺失专项**，由 PDP 或 floor 守卫显式处理，
 * 不允许适配器用默认值「脑补」成安全上下文。
 */
export interface AuthZenRequest {
  readonly subject: AuthZenActor;
  readonly action: AuthZenAction;
  readonly resource: AuthZenResource;
  readonly context: AuthZenContext;
}
