import { TOOL_NAMES } from "../../../contracts/ports/tool/toolNames.ts";
import { Shape } from '../../../foundation/shape/shape.ts';

export const toolExposureShape = Shape.objectOf({
  categories: Shape.arrayOf(
    Shape.objectOf({
      id: Shape.isString,
      hint: Shape.isString,
      keywords: Shape.arrayOf(Shape.isString),
      tools: Shape.arrayOf(Shape.isString),
    }),
  ),
  reasons: Shape.objectOf({
    noTools: Shape.isString,
    noCategoryHit: Shape.isString,
    matched: Shape.isString,
  }),
});
export const REGISTERED_TOOL_NAMES: ReadonlySet<string> = new Set<string>(Object.values(TOOL_NAMES));
