import type { Infer } from "../shapeGuard/infer.ts";
import type { harnessTextsShape } from "./harnessTextsValues.ts";

export type HarnessTextsData = Infer<typeof harnessTextsShape>;
