import type { AgUiActivityDeltaEvent } from "./agUiActivityDeltaEvent.ts";
import type { AgUiActivitySnapshotEvent } from "./agUiActivitySnapshotEvent.ts";
import type { AgUiCustomEvent } from "./agUiCustomEvent.ts";
import type { AgUiMessagesSnapshotEvent } from "./agUiMessagesSnapshotEvent.ts";
import type { AgUiRawEvent } from "./agUiRawEvent.ts";
import type { AgUiReasoningContentEvent } from "./agUiReasoningContentEvent.ts";
import type { AgUiReasoningEndEvent } from "./agUiReasoningEndEvent.ts";
import type { AgUiReasoningStartEvent } from "./agUiReasoningStartEvent.ts";
import type { AgUiRunErrorEvent } from "./agUiRunErrorEvent.ts";
import type { AgUiRunFinishedEvent } from "./agUiRunFinishedEvent.ts";
import type { AgUiRunStartedEvent } from "./agUiRunStartedEvent.ts";
import type { AgUiStateDeltaEvent } from "./agUiStateDeltaEvent.ts";
import type { AgUiStateSnapshotEvent } from "./agUiStateSnapshotEvent.ts";
import type { AgUiStepFinishedEvent } from "./agUiStepFinishedEvent.ts";
import type { AgUiStepStartedEvent } from "./agUiStepStartedEvent.ts";
import type { AgUiTextMessageContentEvent } from "./agUiTextMessageContentEvent.ts";
import type { AgUiTextMessageEndEvent } from "./agUiTextMessageEndEvent.ts";
import type { AgUiTextMessageStartEvent } from "./agUiTextMessageStartEvent.ts";
import type { AgUiToolCallArgsEvent } from "./agUiToolCallArgsEvent.ts";
import type { AgUiToolCallEndEvent } from "./agUiToolCallEndEvent.ts";
import type { AgUiToolCallResultEvent } from "./agUiToolCallResultEvent.ts";
import type { AgUiToolCallStartEvent } from "./agUiToolCallStartEvent.ts";

/** AG-UI 事件联合。 */
export type AgUiEvent =
  | AgUiRunStartedEvent
  | AgUiRunFinishedEvent
  | AgUiRunErrorEvent
  | AgUiStepStartedEvent
  | AgUiStepFinishedEvent
  | AgUiTextMessageStartEvent
  | AgUiTextMessageContentEvent
  | AgUiTextMessageEndEvent
  | AgUiToolCallStartEvent
  | AgUiToolCallArgsEvent
  | AgUiToolCallEndEvent
  | AgUiToolCallResultEvent
  | AgUiStateSnapshotEvent
  | AgUiStateDeltaEvent
  | AgUiMessagesSnapshotEvent
  | AgUiActivitySnapshotEvent
  | AgUiActivityDeltaEvent
  | AgUiReasoningStartEvent
  | AgUiReasoningContentEvent
  | AgUiReasoningEndEvent
  | AgUiRawEvent
  | AgUiCustomEvent;
