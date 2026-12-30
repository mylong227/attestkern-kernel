/** 批次中已派发、尚未提交配对的调用引用。参数和结果仍由原执行链处理。 */
export class ToolActivity {
  private readonly active = new Map<string, { callId: string; tool: string }>();

  public start(call: { readonly id: string; readonly name: string }): void {
    this.active.set(call.id, { callId: call.id, tool: call.name });
  }

  public finish(callId: string): void {
    this.active.delete(callId);
  }

  public clear(): void {
    this.active.clear();
  }

  public snapshot(): readonly { readonly callId: string; readonly tool: string }[] {
    return [...this.active.values()];
  }
}
