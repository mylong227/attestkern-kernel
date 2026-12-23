import { Shape } from '../../../foundation/shape/shape.ts';

/** 出口配置的结构守卫；跨字段端口约束由消费端复核。 */
export const NETWORK_EGRESS_FIELDS = {
  allowedHosts: Shape.arrayOf(Shape.isString), allowedPorts: Shape.optional(Shape.arrayOf(Shape.isInteger)),
  mode: Shape.optional(Shape.literal('guard', 'proxy', 'blocked')), proxyPort: Shape.optional(Shape.isInteger),
  blockPrivateRanges: Shape.optional(Shape.isBoolean),
  idleTimeoutMs: Shape.optional(Shape.isInteger), proxyToken: Shape.optional(Shape.matching(/^[a-f0-9]{64}$/)),
  injectCredentials: Shape.optional(Shape.recordOf(Shape.recordOf(Shape.matching(/^[^\r\n]*$/)))),
};
export const NETWORK_EGRESS_SHAPE = Shape.objectOf(NETWORK_EGRESS_FIELDS);
