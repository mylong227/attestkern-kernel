
/**
 * 回执载荷契约（M5 立信）。
 *
 * 对齐 IETF draft-marques-asqav-compliance-receipts 的**字段语义**（单 issuer 线性链、
 * 规范化字节哈希、前驱绑定）；可选字段 `retentionUntil` / `counterpartyBinding` 已进入载荷，
 * 策略检查见 `ReceiptPolicy`。**明确不做**：法律合规声明（未实现项清单见 docs/SECURITY.md）。
 *
 * 措辞纪律：本模块「可用于支撑 EU AI Act Art.12(1) 的自动记录义务」，不宣称「合规」。
 */

/** 回执记录的动作（agent 执行面的事实，不含敏感正文——argsDigest 是参数的哈希摘要）。 */
export type ReceiptAction =
  | {
      readonly kind: 'tool_call';
      readonly toolName: string;
      /** 工具参数的 SHA-256 hex 摘要（参数正文可含敏感值，不入回执）。 */
      readonly argsDigest: string;
      readonly ok: boolean;
    }
  | {
      readonly kind: 'model_call';
      readonly model: string;
      /** 该次调用的消息预算指纹（JCS 摘要），不是消息正文。 */
      readonly promptDigest: string;
      readonly ok: boolean;
    }
  | {
      readonly kind: 'checkpoint';
      readonly label: string;
      readonly eventCount: number;
    }
  | {
      /** 外部透明日志锚定回写（P0-A）：批量锚成功后落一条线性链事件。 */
      readonly kind: 'transparency_checkpoint';
      readonly log: string;
      readonly logIndex: number;
      readonly checkpointHash: string;
    };
