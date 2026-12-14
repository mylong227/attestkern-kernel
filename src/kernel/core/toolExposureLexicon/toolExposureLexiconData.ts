import type { Infer } from "../../util/shapeGuard/infer.ts";
import type { toolExposureShape } from "./toolExposureLexiconValues.ts";

export type ToolExposureLexiconData = Infer<typeof toolExposureShape>;
