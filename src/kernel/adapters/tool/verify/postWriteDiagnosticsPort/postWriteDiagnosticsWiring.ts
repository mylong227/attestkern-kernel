import type { LspDiagnosticReport } from '../../../../../contracts/ports/tool/lsp/lspDiagnosticReport.ts';

/** 装饰器装配项（全部由组合根注入）。 */
export interface PostWriteDiagnosticsWiring {
  /** 装配期工作区根（**回落值**；调用期 `context.workspaceRoot` 非空时以它为准，子代理即靠此隔离）。 */
  readonly workspaceRoot: string;
  /** 诊断取值（生产为 `LspPort.diagnostics` 绑定）。 */
  readonly diagnostics: (absoluteFile: string) => Promise<LspDiagnosticReport>;
  /** 触发器：该工具调用是否应触发写后诊断（由组合根按写类工具 + 源码扩展名判定）。 */
  readonly shouldCheck: (toolName: string, args: Readonly<Record<string, unknown>>) => boolean;
}
