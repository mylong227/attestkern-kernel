
import type { TextResponseFormat } from "./modelResponseFormat/textResponseFormat.ts";
export type { JsonObjectResponseFormat } from "./modelResponseFormat/jsonObjectResponseFormat.ts";
export type { JsonSchemaResponseFormat } from "./modelResponseFormat/jsonSchemaResponseFormat.ts";
export type { TextResponseFormat } from "./modelResponseFormat/textResponseFormat.ts";

import type { JsonObjectResponseFormat } from "./modelResponseFormat/jsonObjectResponseFormat.ts";

import type { JsonSchemaResponseFormat } from "./modelResponseFormat/jsonSchemaResponseFormat.ts";

/** 结构化输出的请求侧意图。 */
export type ModelResponseFormat =
  TextResponseFormat | JsonObjectResponseFormat | JsonSchemaResponseFormat;
