
/**
 * 单条危险命令规则。
 *
 * - `string`：`dangerous-commands.json` 口径的**规范化子串短语**（大小写不敏感、空白已折叠）；
 * - `RegExp`：对**原始命令**执行的正则（适配器补充规则走这条）。
 */
export type CommandRule = string | RegExp;
