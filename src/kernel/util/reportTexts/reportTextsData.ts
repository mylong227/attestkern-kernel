import type { Infer } from "../shapeGuard/infer.ts";
import type { reportTextsShape } from "./reportTextsValues.ts";

export type ReportTextsData = Infer<typeof reportTextsShape>;
