
/**
 * 假完成探测：检查刚写入的产物是否含未完成标记（如 TODO/TBD）。
 * 返回未完成原因（注入到回灌文本）；无问题时返回 `undefined`。
 */
export type FakeCompletionProbe = (
  toolName: string,
  args: Readonly<Record<string, unknown>>,
) => Promise<string | undefined> | string | undefined;
