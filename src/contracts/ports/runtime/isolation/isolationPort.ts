import type { IsolationLevel } from "../../capability/isolationLevel.ts";
import type { IsolationRequest } from "./isolationRequest.ts";
import type { IsolationResult } from "./isolationResult.ts";

/**
 * 隔离端口：按资产声明的档位执行载荷。
 *
 * 实现须：**确定性**（同输入同结论）、**不静默降档**、**每次给可读拒因**。
 */
export interface IsolationPort {
  /**
   * 在（至多请求档位的）隔离内执行载荷。
   * @param request 请求（资产 + 载荷 + 可选档位/超时）
   * @returns 执行结果或拒因
   */
  run<T>(request: IsolationRequest<T>): Promise<IsolationResult<T>>;
  /**
   * 某档位当前是否可达（供组合根/CLI 如实申报能力边界）。
   * @param level 档位
   * @returns 可达为 true
   */
  available(level: IsolationLevel): boolean;
}
