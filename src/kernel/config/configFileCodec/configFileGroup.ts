import type { FileConfig } from '../../../contracts/ports/config/fileConfig.ts';

export const CONFIG_FILE_GROUPS = {
  model: [
    'modelAdapter',
    'baseUrl',
    'apiKey',
    'apiKeyDpapi',
    'model',
    'reasoning',
    'providerPresets',
    'modelRouter',
    'providerKeys',
    'providerKeysDpapi',
    'modelRetry',
    'modelRetryMaxAttempts',
    'modelRetryBaseDelayMs',
    'modelCircuitBreaker',
    'modelCircuitBreakerThreshold',
    'modelCircuitBreakerOpenMs',
  ],
  storage: ['storageAdapter', 'storageDir'],
  workspace: ['workspace', 'workspaces'],
  profile: ['extends'],
  approval: ['approval', 'approvalSuspend', 'approvalResumeTtlMs', 'permission', 'escalation', 'calibratedAutonomy', 'rbac'],
  sandbox: ['sandbox', 'elevatedSandbox', 'ssrfPolicy'],
  tools: ['toolCache', 'limits'],
  context: ['retrievalContext', 'semanticRecall', 'contextPolicy', 'interjection'],
  memory: [
    'longTermMemoryEncryption',
    'longTermMemoryGovernance',
    'longTermMemoryKeyFile',
  ],
  cost: ['costBudgetUsd', 'costBudgetOnExceed', 'costBudgetSoftRatio', 'turnCostEnvelopeUsd'],
  mcp: ['mcpServers'],
  plugins: ['plugin', 'pluginProfile', 'capability'],
  skills: ['skills'],
  media: ['media'],
  evolution: ['evolutionRlvr'],
  decision: ['decisionEngine'],
  capflow: ['capflow'],
  ui: ['locale', 'chatMode'],
  agent: ['maxSteps'],
} as const satisfies Record<string, readonly (keyof FileConfig)[]>;

/** 段名。 */
export type ConfigFileGroup = keyof typeof CONFIG_FILE_GROUPS;
