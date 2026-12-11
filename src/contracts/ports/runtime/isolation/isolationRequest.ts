import type { CapabilityRecord } from "../../capability/capabilityRecord.ts";
import type { IsolationLevel } from "../../capability/isolationLevel.ts";
import type { IsolationPayload } from './isolationPayload.ts';

/** 隔离执行请求。 */
export interface IsolationRequest<T> {
  /** 受治理资产（其 `governance.isolation` 是**下限**：请求只能更严）。 */
  readonly asset: CapabilityRecord;
  /** 载荷。 */
  readonly payload: IsolationPayload<T>;
  /**
   * 请求档位（缺省 = 资产声明的档位）。比资产声明**更松** ⇒ 默认拒（`downgrade-not-allowed`）。
   */
  readonly level?: IsolationLevel | undefined;
  /** 执行超时（毫秒；缺省由档位实现给保守值）。 */
  readonly timeoutMs?: number | undefined;
}
