/** vendor 的 AG-UI 官方 Schema 一致性基线（版本 + tarball 摘要 + 事件类型全集）。 */
export interface AgUiSchemaBaseline {
  readonly vendor: string;
  readonly version: string;
  readonly tarballSha256: string;
  readonly schemaUrl: string;
  readonly eventTypes: readonly string[];
}
