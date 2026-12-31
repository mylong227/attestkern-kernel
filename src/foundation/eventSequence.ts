/** 旧事件允许缺少序号。只有从未编号的历史才以条数为起点。 */
export class EventSequence {
  public static next(events: readonly { readonly seq?: number }[]): number {
    const last = events.findLast(event => event.seq !== undefined);
    return (last?.seq ?? events.length) + 1;
  }
}
