
/**
 * DNS 解析器端口：`lookup(hostname, { all: true })` 的最小结构面。
 * 生产缺省绑 `node:dns/promises`；判据注入桩实现以离线覆盖「域名→危险 IP」路径。
 */
export type SsrfDnsResolver = (
  hostname: string,
) => Promise<readonly { address: string; family: number }[]>;
