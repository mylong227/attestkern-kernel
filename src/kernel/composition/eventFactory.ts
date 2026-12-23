import { EventFactory as CoreEventFactory } from '../core/eventFactory.ts';
import { hostIds } from '../util/id.ts';

/** 独立使用 /runtime 事件工厂时沿用进程编号序列。 */
export class EventFactory extends CoreEventFactory {
  public constructor() {
    super(hostIds);
  }
}

export const eventFactory = new EventFactory();
