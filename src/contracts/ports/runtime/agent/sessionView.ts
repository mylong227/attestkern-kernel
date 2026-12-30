import type { SessionEvent } from '../event/sessionEvent.ts';

/** 同一历史截面的宿主读模型。仅提供请求引用，不授予执行权。 */
export class SessionView {
  public readonly events: readonly SessionEvent[];
  public readonly head?: { readonly seq: number; readonly eventId: string };
  public readonly pending: readonly {
    readonly callId: string;
    readonly toolName?: string;
    readonly status: 'in-flight' | 'waiting' | 'unresolved';
    readonly requestId?: string;
    readonly kind?: string;
  }[];
  public readonly recovery: 'none' | 'completed' | 'deferred';
  /** 当前宿主已预留或正在执行该会话。缓存里的历史不能证明它仍在运行。 */
  public readonly active: boolean;

  public constructor(
    public readonly sessionId: string, events: readonly SessionEvent[],
    options: {
      readonly recovery?: SessionView['recovery'];
      readonly active?: boolean;
      readonly effects?: readonly { readonly callId: string; readonly tool: string }[];
    } = {},
  ) {
    this.recovery = options.recovery ?? 'none';
    this.active = options.active ?? false;
    this.events = events.map(SessionView.visible);
    const last = this.events.at(-1);
    if (last?.seq !== undefined) this.head = { seq: last.seq, eventId: last.id };
    const calls = new Map<string, SessionView['pending'][number]>();
    for (const { type, payload } of this.events) {
      if (!payload || typeof payload !== 'object') continue;
      const callId = 'callId' in payload && payload.callId;
      const requestId = 'requestId' in payload && payload.requestId;
      if (type === 'tool_call' && typeof callId === 'string') {
        calls.set(callId, {
          callId, status: options.active ? 'in-flight' : 'unresolved',
          ...('name' in payload && typeof payload.name === 'string' && { toolName: payload.name }),
        });
      } else if (type === 'tool_result' && typeof callId === 'string') {
        calls.delete(callId);
      } else if (type === 'turn_interrupted') {
        for (const request of SessionView.requests(payload)) {
          const id = request.requestId;
          calls.set(id, {
            ...calls.get(id), callId: id, requestId: id, status: 'waiting',
            ...(request.kind && { kind: request.kind }),
            ...(request.toolName && { toolName: request.toolName }),
          });
        }
      } else if (type === 'turn_resumed' && typeof requestId === 'string') calls.delete(requestId);
    }
    for (const effect of options.effects ?? []) {
      if (!calls.has(effect.callId)) {
        calls.set(effect.callId, { callId: effect.callId, toolName: effect.tool, status: options.active ? 'in-flight' : 'unresolved' });
      }
    }
    this.pending = [...calls.values()];
  }

  private static requests(payload: SessionEvent['payload']) {
    if (!payload || typeof payload !== 'object' || !('pendingRequests' in payload) ||
        !Array.isArray(payload.pendingRequests)) return [];
    const records: readonly SessionEvent['payload'][] = payload.pendingRequests;
    return records.flatMap(item => {
      if (!item || typeof item !== 'object' || !('requestId' in item) || typeof item.requestId !== 'string') return [];
      return [{
        requestId: item.requestId,
        ...('kind' in item && typeof item.kind === 'string' && { kind: item.kind }),
        ...('toolName' in item && typeof item.toolName === 'string' && { toolName: item.toolName }),
      }];
    });
  }

  /** 中断事件使用白名单投影。令牌、参数摘要和协议续跑现场仅保留在受信存档。 */
  public static visible(event: SessionEvent): SessionEvent {
    if (event.type !== 'turn_interrupted') return event;
    const { payload } = event;
    const reason = payload && typeof payload === 'object' && 'reason' in payload ? payload.reason : undefined;
    return { ...event, payload: {
      pendingRequests: SessionView.requests(payload), ...(typeof reason === 'string' && { reason }),
    } };
  }
}
