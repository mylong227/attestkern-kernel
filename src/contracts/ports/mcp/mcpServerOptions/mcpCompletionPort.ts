/** 对提示参数、资源模板变量提供有序候选。 */
export interface McpCompletionPort {
  complete(request: {
    readonly ref: { readonly type: 'ref/prompt'; readonly name: string } | { readonly type: 'ref/resource'; readonly uri: string };
    readonly argument: { readonly name: string; readonly value: string };
    readonly context?: { readonly arguments: Readonly<Record<string, string>> };
  }): Promise<{ readonly values: readonly string[]; readonly total?: number; readonly hasMore?: boolean }>;
}
