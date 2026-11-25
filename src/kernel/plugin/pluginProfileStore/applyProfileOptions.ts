
/**
 * @beta
 * 激活选项（事件回调，便于 UI/RPC 实时反馈）。
 */
export interface ApplyProfileOptions {
  readonly onInstall?: (name: string) => void;
  readonly onLoad?: (name: string) => void;
  readonly onUnload?: (name: string) => void;
  readonly onError?: (name: string, error: unknown) => void;
}
