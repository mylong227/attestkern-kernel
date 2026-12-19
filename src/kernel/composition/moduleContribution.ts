import { z } from 'zod';

import type { ConfigSlice } from '../config/slices/configSlice.ts';

/**
 * 模块登记项：id、依赖模块、配置切片、必需/可选端口声明。
 *
 * 依赖以类型化字段表达（不用 `ReadonlyMap<PortId, unknown>` 字符串 map 隐藏依赖）；
 * 必需与可选端口分开列，缺失必需端口时由组合根启动失败。本阶段只登记配置切片，
 * 端口清单留空待阶段 3 迁移，不建空壳安装器。
 */
export interface ModuleContribution {
  /** 模块 id（唯一）。 */
  readonly id: string;
  /** 依赖的模块 id（无环；仅声明，阶段 3 起由组合根校验）。 */
  readonly requires: ReadonlyArray<string>;
  /** 本模块拥有的配置切片。 */
  readonly configSlices: ReadonlyArray<ConfigSlice<z.ZodType>>;
  /** 必需端口名（缺失即启动失败；阶段 3 起消费）。 */
  readonly requiredPorts: ReadonlyArray<string>;
  /** 可选端口名（缺失时 fail-closed 降级；阶段 3 起消费）。 */
  readonly optionalPorts: ReadonlyArray<string>;
}
