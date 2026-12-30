/** 排队仅在当前进程有效。applied 表示用户事件在步骤边界写入并确认持久化。 */
export interface SteeringReceipt {
  readonly sessionId: string;
  readonly turnId: string;
  readonly messageId: string;
  readonly status: 'queued' | 'ended' | 'full' | 'rejected';
  readonly completion: Promise<{
    readonly status: 'applied' | 'ended' | 'cancelled' | 'full' | 'rejected' | 'unknown';
    readonly eventId?: string;
    readonly seq?: number;
  }>;
}
