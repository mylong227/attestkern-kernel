import type { Infer } from "../shapeGuard/infer.ts";
import type { toolExposureShape } from "./toolExposureLexiconValues.ts";

export type ToolExposureLexiconData = Infer<typeof toolExposureShape>;
