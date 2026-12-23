import type { Infer } from "../../../foundation/shape/infer.ts";
import type { harnessTextsShape } from "./harnessTextsValues.ts";

export type HarnessTextsData = Infer<typeof harnessTextsShape>;
