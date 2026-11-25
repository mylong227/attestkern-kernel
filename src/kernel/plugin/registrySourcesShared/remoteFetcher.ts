
/**
 * @beta
 * 拉取远程 JSON 的函数签名（可注入，便于离线测试）。
 */
export type RemoteFetcher = (url: string) => Promise<unknown>;
