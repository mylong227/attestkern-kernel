import type { ModelPort } from "../../../../contracts/ports/model/model.ts";
import type { ModelAdapterConfig } from "./modelAdapterConfig.ts";

/** 一张表的一行：适配器标识 → 兜底数据来源 + 构造器。 */
export interface ModelAdapterSpec {
  /** 适配器标识（`--model-adapter` / 厂商预设的 `adapter` 取值）。 */
  readonly id: string;
  /**
   * `defaults/endpoints.json` 中 `modelAdapters` 的记录 id（兜底端点 / 兜底模型 / env 名从这里取）。
   * 缺省表示该适配器无兜底数据需求（`mock`）。
   */
  readonly defaultsId?: string;
  /**
   * 构造实例（唯一允许 `new` 各模型适配器的位置）。
   * @param config 端点 / 模型 / Key。
   * @returns 模型端口。
   */
  readonly create: (config: ModelAdapterConfig) => ModelPort;
}
