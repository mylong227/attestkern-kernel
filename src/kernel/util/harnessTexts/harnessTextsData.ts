import type { InferShape } from "../harnessTexts/inferShape.ts";
import type { harnessTextsShape } from "./harnessTextsValues.ts";

export type HarnessTextsData = InferShape<typeof harnessTextsShape>;
