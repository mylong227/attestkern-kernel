
import type { ModelCapabilityRow } from '../../../contracts/ports/model/capability/modelCapabilityRow.ts';

/** 能力清单（「全部能力」的可核对外形；计数随运行实时变化）。 */
export interface AttestKernelCapabilities {
  readonly workspaceRoot: string;
  readonly model: string;
  /**
   * 已配置模型的能力矩阵行（EX-01）：协议 / 端点 / 提供商 / 模型版本 × 能力轴，每格带状态与证据
   * （已声明 / 受控测试通过 / 真实验证通过 / 不支持 / 未知）。读取最近证据，不触发探测；
   * 宿主直接注入 ModelPort 时没有可识别的模型版本，此字段缺省。
   */
  readonly modelCapabilities?: readonly ModelCapabilityRow[] | undefined;
  readonly storage: string;
  readonly tools: number;
  readonly skills: number;
  readonly longTermMemory: boolean;
  readonly planMode: boolean;
  readonly approvals: string;
  readonly sandbox: string;
  /** 运行时只读观测，不启动模型、命令或外部服务。 */
  readonly readiness?: {
    readonly model: 'mock' | 'configured-unprobed';
    readonly storage: 'memory' | 'configured-unprobed';
    readonly commands: 'no-wrapper' | 'policy-denied' | 'requires-approval-check';
    readonly verification: 'disabled' | 'no-independent-counts' | 'reporter-configured';
    readonly isolation?: {
      readonly trust: 'trusted' | 'untrusted' | 'unknown';
      readonly policyVersion: string;
      readonly required: readonly string[];
      readonly missing: readonly string[];
      readonly satisfied: boolean;
    };
  };
  /** 已配置客户端的出口档位；none 不代表 OS 级网络封锁。 */
  readonly egress: 'proxy' | 'blocked' | 'none';
  /** 网络出口隔离的机器可读能力自述（区分硬阻断/代理强制/仅建议）。 */
  readonly networkIsolation: import('../../../contracts/ports/runtime/sandbox/networkIsolationCapability.ts').NetworkIsolationCapability;
  readonly workbench:
    | { readonly host: string; readonly port: number; readonly url: string }
    | undefined;
  readonly mcp: { readonly tools: readonly string[] } | undefined;
  readonly mcpServe: { readonly url: string } | undefined;
  readonly receipts:
    | {
        readonly issuerId: string;
        readonly signed: boolean;
        readonly anchored: boolean;
        readonly persisted: boolean;
        readonly certificates: boolean;
        readonly count: number;
      }
    | undefined;
  readonly embedding: boolean;
  /** 语义召回诚实标记（M61）：requested=配置/env 请求；active=嵌入端口实际在位。requested&&!active ⇒ SEMANTIC_RECALL_DEGRADED（BM25-only 降档）。 */
  readonly semanticRecall: { readonly requested: boolean; readonly active: boolean };
  /** (M23) 媒体抽帧栈（view_image / view_media 的地基，恒装配）。 */
  readonly mediaStack: boolean;
  /** (M23) 插件体系切片（`plugin.enabled` 门控）。 */
  readonly pluginStack: boolean;
  /** (M23) 统一资产协议切片（`capability.enabled` 门控）。 */
  readonly capabilityStack: boolean;
  readonly evolution: boolean;
  readonly native: boolean;
  readonly telemetry: boolean;
  /**
   * 安全姿势（如实报告「哪些护栏开、哪些关」，不把配置误读成已隔离）。
   *
   * `approval` / `sandbox` 是端口名（`auto` / `deny` / `PolicySandbox` 等），
   * 不是安全等级承诺；`rbac` / `selfVerify` 只表示是否启用。
   */
  readonly securityPosture: {
    readonly promptInjectionGuard: 'off' | 'shadow' | 'enforce';
    readonly provenanceGuard: 'off' | 'shadow' | 'enforce';
    readonly intentPolicy: 'off' | 'shadow' | 'enforce';
    readonly ctaMode: 'off' | 'shadow' | 'enforce';
    /** 校准自主性（M45）：'on' = 共形放权装饰器已装配（统计保证见 ConformalRiskCalibrator）。 */
    readonly calibratedAutonomy: 'off' | 'on';
    readonly approval: string;
    readonly sandbox: string;
    readonly rbac: boolean;
    readonly selfVerify: boolean;
    readonly receiptsSigned: boolean;
    /** 工作台是否监听（缺省 false；宿主显式 `workbench: true/object` 才开）。 */
    readonly workbenchEnabled: boolean;
    /** 工作台是否配置了 Bearer 令牌（false = 仅靠回环 Origin/Host 防线）。 */
    readonly workbenchToken: boolean;
  };
}
