import type { ModelRequest } from '../../../../contracts/ports/model/modelRequest.ts';
import type { ModelCapabilityAxis } from '../../../../contracts/ports/model/capability/modelCapabilityAxis.ts';
import type { RouteCapability } from '../../../../contracts/ports/model/capability/routeCapability.ts';

const ROUTE_AXES: Readonly<Record<RouteCapability, ModelCapabilityAxis>> = {
  tools: 'tools',
  'json-object': 'jsonObject',
  'json-schema': 'jsonSchema',
  images: 'images',
  files: 'files',
};

const AXIS_ROUTES: Readonly<Partial<Record<ModelCapabilityAxis, RouteCapability>>> = {
  tools: 'tools',
  jsonObject: 'json-object',
  jsonSchema: 'json-schema',
  images: 'images',
  files: 'files',
};

/**
 * 请求需要哪些能力轴（纯计算）。路由候选过滤与派发前门禁共用这一份推导，
 * 避免「路由认为需要、门禁认为不需要」的两套口径。
 */
export class ModelRequirementAxes {
  // 纯静态工具类：私有构造器只为禁止实例化。
  private constructor() {}

  /**
   * 从请求推导必需能力：工具规格或工具历史 ⇒ tools；结构化输出按种类；附件按图像 / 文件。
   * @param request 模型请求（只读 tools / messages / responseFormat）。
   * @returns 必需能力轴（去重，按固定顺序）。
   */
  public static of(
    request: Pick<ModelRequest, 'tools' | 'messages' | 'responseFormat'>,
  ): readonly ModelCapabilityAxis[] {
    const required: ModelCapabilityAxis[] = [];
    if (request.tools.length || request.messages.some((m) => m.role === 'tool' || m.toolCalls?.length)) {
      required.push('tools');
    }
    const kind = request.responseFormat?.kind;
    if (kind !== undefined && kind !== 'text') required.push(ROUTE_AXES[kind]);
    if (request.messages.some((m) => m.images?.length)) required.push('images');
    if (request.messages.some((m) => m.files?.length)) required.push('files');
    return required;
  }

  /**
   * 同一推导在路由条目 `capabilities` 名称空间里的表示（供候选过滤按部署方声明比对）。
   * @param request 模型请求。
   * @returns 必需的路由能力名。
   */
  public static routeOf(request: Pick<ModelRequest, 'tools' | 'messages' | 'responseFormat'>): readonly RouteCapability[] {
    return ModelRequirementAxes.of(request).map((axis) => AXIS_ROUTES[axis] as RouteCapability);
  }

  /**
   * 路由条目 `capabilities` 名称 → 能力轴（候选过滤的跳过原因要按轴给出修复方式）。
   * @param capability 路由能力名。
   * @returns 对应的能力轴。
   */
  public static axisOfRoute(capability: RouteCapability): ModelCapabilityAxis {
    return ROUTE_AXES[capability];
  }

  /**
   * 部署方在路由条目上声明的能力 → 可标为 `declared` 的轴；`maxContextTokens` 是上下文上限的声明。
   * @param capabilities 路由条目的 `capabilities`。
   * @param maxContextTokens 路由条目的 `maxContextTokens`。
   * @returns 声明的能力轴。
   */
  public static fromRoute(
    capabilities: readonly RouteCapability[] | undefined,
    maxContextTokens: number | undefined,
  ): readonly ModelCapabilityAxis[] {
    const declared = (capabilities ?? []).map((capability) => ROUTE_AXES[capability]);
    return maxContextTokens === undefined ? declared : [...declared, 'maxContext'];
  }
}
