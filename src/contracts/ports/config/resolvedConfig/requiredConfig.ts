import type { OmniHarnessConfig } from "../omniHarnessConfig.ts";
import type { RequiredConfigKeys } from "./requiredConfigKeys.ts";

/** 把 {@link RequiredConfigKeys} 对应的字段从可选收紧为必填（`undefined` 一并剔除）。 */
export type RequiredConfig = Omit<OmniHarnessConfig, RequiredConfigKeys> & {
  readonly [P in RequiredConfigKeys]-?: Exclude<OmniHarnessConfig[P], undefined>;
};
