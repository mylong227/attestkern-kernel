import type { Infer } from "../../../foundation/shape/infer.ts";
import type { toolExposureShape } from "./toolExposureLexiconValues.ts";

export type ToolExposureLexiconData = Infer<typeof toolExposureShape>;
