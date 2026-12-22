import { bootstrapTexts } from './bootstrapTexts.ts';
import { textCatalog } from './textCatalog.ts';
import { ToolDefinitionTexts } from './toolDefinitionTexts.ts';

/** 现有工具定义共用同一份已校验目录。 */
export const ToolTexts = new ToolDefinitionTexts(textCatalog, bootstrapTexts);
