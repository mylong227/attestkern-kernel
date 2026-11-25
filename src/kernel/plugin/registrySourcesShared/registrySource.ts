import { type PluginDescriptor } from "../manifest.ts";

/**
 * @beta
 * registry 源：提供插件发现能力。
 */
export interface RegistrySource {
  /** 源类型。 */
  readonly kind: 'local' | 'bundled' | 'remote';
  /** 按查询过滤（空查询=全量）。 */
  search(query?: string): Promise<PluginDescriptor[]>;
  /** 按唯一名取（不存在返回 undefined）。 */
  get(name: string): Promise<PluginDescriptor | undefined>;
}
