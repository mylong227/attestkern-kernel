import type { Routine } from '../../../contracts/ports/schedule/routine.ts';

/** 持久化存储结构。 */
export interface RoutineStoreData {
  routines: Routine[];
}
