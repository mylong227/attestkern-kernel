/** Worker 回传消息：成功值 / 明确拒因 / 原始失败（由宿主分类）。 */
export type IsolationVmWorkerMessage =
  | {
      /** 执行成功。 */
      readonly kind: 'ok';
      /** 载荷返回值（结构化克隆）。 */
      readonly value: unknown;
    }
  | {
      /** 已明确分类的拒因。 */
      readonly kind: 'denied';
      /** 拒因分类（仅 Worker 能直接判定的两类）。 */
      readonly code: 'payload-unsupported' | 'timeout';
      /** 可读原因。 */
      readonly reason: string;
    }
  | {
      /** 原始失败（`uncaughtException` / 普通异常），由宿主归类。 */
      readonly kind: 'failure';
      /** 可读原因（含原始 message）。 */
      readonly reason: string;
    };