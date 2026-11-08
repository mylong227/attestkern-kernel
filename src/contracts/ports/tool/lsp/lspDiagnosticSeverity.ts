/**
 * @beta
 * 诊断严重度（对齐 LSP `DiagnosticSeverity`，缺失时按 warning 处理）。
 */
export const LSP_DIAGNOSTIC_SEVERITIES = ['error', 'warning', 'info', 'hint'] as const;

export type LspDiagnosticSeverity = (typeof LSP_DIAGNOSTIC_SEVERITIES)[number];
