
/** MCP Skills 描述（`skills/list` / `skills/get`）。 */
export interface McpSkillDescriptor {
  readonly name: string;
  readonly description: string;
  readonly tags?: readonly string[] | undefined;
  readonly license?: string | undefined;
  readonly compatibility?: string | undefined;
  readonly metadata?: Readonly<Record<string, string>> | undefined;
  readonly allowedTools?: readonly string[] | undefined;
  readonly instructions?: string | undefined;
}
