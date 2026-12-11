import type { CapabilityRecord } from "../../../contracts/ports/capability/capabilityRecord.ts";
import type { CapabilityRegistryPort } from "../../../contracts/ports/capability/capabilityRegistryPort.ts";
import type { CapabilitySchemaRegistryPort } from "../../../contracts/ports/capability/capabilitySchemaRegistryPort.ts";
import { type IsolationLevel } from "../../../contracts/ports/capability/isolationLevel.ts";
import { type TrustTier } from "../../../contracts/ports/capability/trustTier.ts";
import type { PromotionLedgerPort } from '../../../contracts/ports/runtime/evolution/promotionLedger/promotionLedgerPort.ts';
import type { IsolationPayload } from '../../../contracts/ports/runtime/isolation/isolationPayload.ts';
import type { IsolationPort } from '../../../contracts/ports/runtime/isolation/isolationPort.ts';
import { type PublisherTrust } from "../assetPackCodec.ts";

/** 装配项。 */
export interface AssetPackInstallerOptions {
  /** 目标注册表（入册面）。 */
  readonly registry: CapabilityRegistryPort;
  /** 类型注册表（校验与默认档来源）。 */
  readonly schemas: CapabilitySchemaRegistryPort;
  /** 台账（**缺省 = 拒装**：无账不生效）。 */
  readonly ledger?: PromotionLedgerPort | undefined;
  /**
   * 装配下限（与 `CapabilityStackAssembler` 同源；缺省 `evolved` / `vm`——
   * 外来资产按「进化产物」档起步）。省略 = 用内置下限。
   */
  readonly defaults?: { readonly trustTier: TrustTier; readonly isolation: IsolationLevel } | undefined;
  /** ISO 时间戳注入（记录出生时间；本类不读墙钟）。 */
  readonly now?: (() => string) | undefined;
  /**
   * 隔离阶梯（Wave C · ADR-0010）：注入后启用**档位门禁 + 冒烟**（§4 F3 的第四步）。
   * 缺省 = 不检查（行为与 Wave D2 完全一致，零回归）。
   */
  readonly isolation?: IsolationPort | undefined;
  /**
   * 档位原生冒烟载荷（可选）：为更严档位（`vm` / `os-sandbox` / `wasm`）提供**该档能跑**的载荷。
   *
   * 缺省（不提供）= 更严档位**不冒烟**，理由见文件内注释：「宿主闭包型冒烟」在更严档位上
   * 本来就跑不了（跨 realm 会得到假隔离），强行跑只会得到一句 `payload-unsupported`；
   * 而数据型资产没有自带代码——真正要冒烟的是**资产自带的代码**，那要等有代码型资产。
   */
  readonly smokePayloadFor?:
    | ((record: CapabilityRecord) => IsolationPayload<unknown> | undefined)
    | undefined;
  /**
   * 发布者信任根（runtimeId → ssh-ed25519 公钥；2026-11-07 审计 P1-4）。
   *
   * 给出时：包内公钥必须逐字命中信任根，否则整包拒；未给出时验签仅保证完整性，
   * 该包按「自签」降级到最外部信任档（绝不以 `evolved`/`signed` 档入册）。
   */
  readonly trustedPublishers?: PublisherTrust | undefined;
}
