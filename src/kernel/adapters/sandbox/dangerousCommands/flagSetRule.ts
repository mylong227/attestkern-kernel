
/** 结构层旗标集规则（来自 `dangerous-commands.json` 的 `flagSets`）。 */
export interface FlagSetRule {
  /** 命令词（如 `rm`；匹配器同时识别 `/bin/rm`、`busybox rm` 等路径形态）。 */
  readonly command: string;
  /** 命中后返回的静态标签（如 `rm(recursive+force)`）。 */
  readonly label: string;
  /** 必须**同时**命中的「或」旗标组：外层 AND、内层 OR。 */
  readonly all: readonly (readonly string[])[];
}
