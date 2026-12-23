import type { RuntimeStartupPolicy } from '../../contracts/ports/runtime/runtimeStartupPolicy.ts';
import type { RuntimeModulePorts } from '../../contracts/ports/composition/runtimeModulePorts.ts';
import type { z } from 'zod';

import type { ModuleContext } from '../../contracts/ports/composition/moduleContext.ts';
import type { ServiceKeyLike } from '../../contracts/ports/runtime/serviceKeyLike.ts';
import type { ConfigSlice } from '../config/slices/configSlice.ts';

/**
 * 模块登记项：id、依赖模块、配置切片、必需/可选端口、安装器（阶段 3 步骤 3.1）。
 *
 * 依赖以**强类型令牌**表达（泛型 `ServiceKeyLike<T>`，不是字符串 key/map 隐藏依赖）；
 * 必需与可选端口分开列，缺失/重复/错误 token 由组合根启动失败（fail-closed）。
 * 清单是代码内静态数据，不是 glob/装饰器自注册。
 */
export interface ModuleContribution {
  /** 模块 id（唯一）。 */
  readonly id: string;
  /** 依赖的模块 id（无环，由组合根拓扑校验）。 */
  readonly requires: ReadonlyArray<string>;
  /** 在场时必须先安装，未启用时不产生依赖边。 */
  readonly optionalRequires?: readonly string[];
  /** 本模块拥有的配置切片。 */
  readonly configSlices: ReadonlyArray<ConfigSlice<z.ZodType>>;
  /** 必需端口令牌（缺失或重复即启动失败）。 */
  readonly requiredPorts: ReadonlyArray<ServiceKeyLike<unknown>>;
  /** 可选端口令牌（缺失时 fail-closed 降级，不静默放宽）。 */
  readonly optionalPorts: ReadonlyArray<ServiceKeyLike<unknown>>;
  /** 安装器只返回本模块的具名贡献。资源在组合根按运行时生命周期持有。 */
  readonly installer?: (context: ModuleContext, startup?: RuntimeStartupPolicy) => Partial<RuntimeModulePorts> | void;
}
