import type { IsolationLevel } from "../../capability/isolationLevel.ts";
import type { IsolationDenial } from "./isolationDenial.ts";

/** 隔离执行结果（成功给值与生效档位；失败给拒因，绝不抛裸栈）。 */
export type IsolationResult<T> =
  | {
      /** 执行成功。 */
      readonly ok: true;
      /** 载荷的返回值。 */
      readonly value: T;
      /** 实际生效档位（可能比请求更严——收紧是允许的）。 */
      readonly level: IsolationLevel;
    }
  | {
      /** 执行被拒（fail-closed）。 */
      readonly ok: false;
      /** 拒因。 */
      readonly denied: IsolationDenial;
    };
