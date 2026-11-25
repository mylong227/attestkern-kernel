import type { InferShape } from "../reportTexts/inferShape.ts";
import type { reportTextsShape } from "./reportTextsValues.ts";

export type ReportTextsData = InferShape<typeof reportTextsShape>;
