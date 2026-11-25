
/**
 * @beta
 * 列表摘要。
 */
export interface PluginProfileSummary {
  readonly id: string;
  readonly name: string;
  readonly description?: string | undefined;
  readonly pluginCount: number;
}
