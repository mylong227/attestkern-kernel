import type { EscalationPort } from '../../../contracts/ports/runtime/escalation/escalationPort.ts';
import type { SandboxPort } from '../../../contracts/ports/runtime/sandbox/sandboxPort.ts';
import type { CapFlowPort } from '../../../contracts/ports/security/capflow/capFlowPort.ts';
import type { AuthorizationLedgerPort } from '../../../contracts/ports/receipts/authorizationLedgerPort.ts';
import type { EffectJournalPort } from '../../../contracts/ports/runtime/effectJournal/effectJournalPort.ts';
import type { StepCtaEnforcerOptions } from '../loop/stepCtaEnforcer/stepCtaEnforcerOptions.ts';
import type { StepAccountingDeps } from './stepAccountingDeps.ts';

/** 安全判定服务在工具执行器创建时绑定，审计与污点评估各收自己的输入。 */
export interface ToolSecurityDeps {
  /** 沙箱端口。 */
  readonly sandbox: SandboxPort;
  /** 升级审批端口（#G3/G4，可选）：运行时装配应注入 `runtime.escalation`。 */
  readonly escalation: EscalationPort | undefined;
  /** 提权后的复核沙箱（#G3/G4，可选）：运行时装配应注入 `runtime.elevatedSandbox`。 */
  readonly elevatedSandbox: SandboxPort | undefined;
  /**
   * 能力数据流防火墙（M59，可选）：执行前 assess（enforce 拒 / shadow 留证）+
   * 执行成功后 observe（按来源信任级授能力）；缺省 undefined = off（零行为变更）。
   */
  readonly capflow: CapFlowPort | undefined;
  /** 效果日志（可选；有副作用工具执行前 intent / 执行后 result）。 */
  readonly effectJournal: EffectJournalPort | undefined;
  /** 单次授权台账（可选；auditRecords 开启时由 Agent 注入）。 */
  readonly authorizationLedger: AuthorizationLedgerPort | undefined;
  readonly accounting: StepAccountingDeps;
  readonly cta: Required<Omit<StepCtaEnforcerOptions, 'audit'>>;
}
