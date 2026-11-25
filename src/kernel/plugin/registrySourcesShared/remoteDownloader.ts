
/**
 * @beta
 * 拉取远程字节的函数签名（可注入，便于离线测试）。
 */
export type RemoteDownloader = (url: string) => Promise<Buffer>;
