import type { InferShape } from "../toolExposureLexicon/inferShape.ts";
import type { toolExposureShape } from "./toolExposureLexiconValues.ts";

export type ToolExposureLexiconData = InferShape<typeof toolExposureShape>;
