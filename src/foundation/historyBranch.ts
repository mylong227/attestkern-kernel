import { Shape } from './shape/shape.ts';

/** 分支沿用当前根账本，执行与证据按分支隔离。只读来源标记，不接受历史余额。 */
export class HistoryBranch {
  public static readonly KIND = 'history_fork';
  public static readonly PREFIX = HistoryBranch.KIND + '_';

  public static owner(sessionId: string, history: readonly {
    readonly sessionId: string; readonly type: string; readonly payload: unknown;
  }[]): string | undefined {
    if (!sessionId.startsWith(this.PREFIX)) return sessionId;
    const markers = history.filter(event => event.type === 'session_meta' && event.sessionId === sessionId &&
      Shape.isObject(event.payload) && event.payload.kind === this.KIND && event.payload.sessionId === sessionId);
    const meta = markers[0]?.payload;
    if (markers.length !== 1 || !Shape.isObject(meta) || !Shape.isString(meta.budgetOwner) ||
        !meta.budgetOwner || meta.budgetOwner.startsWith(this.PREFIX)) return undefined;
    return meta.budgetOwner;
  }
}
