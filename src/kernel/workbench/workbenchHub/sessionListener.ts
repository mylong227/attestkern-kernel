import type { SessionEvent } from "../../../contracts/ports/runtime/event.ts";

/** 订阅回调。 */
export type SessionListener = (event: SessionEvent) => void;
