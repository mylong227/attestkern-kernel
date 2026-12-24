import type { Infer } from "../../../foundation/shape/infer.ts";
import type { reportTextsShape } from "./reportTextsValues.ts";

export type ReportTextsData = Infer<typeof reportTextsShape>;
