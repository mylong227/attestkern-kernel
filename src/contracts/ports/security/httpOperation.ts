export interface HttpOperation {
  readonly protocol: 'mcp' | 'agui';
  readonly operation: string;
  readonly sessionId?: string | undefined;
  readonly input?: unknown;
}
