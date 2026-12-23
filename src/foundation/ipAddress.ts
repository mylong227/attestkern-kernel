/**
 * IP 字面量分类（无第三方依赖）——**SSRF 护栏与出站白名单共用的唯一实现**。
 *
 * ## 为什么抽出来（2026-09-22 修，审计 P3）
 *
 * 同一族判定此前有两份独立实现：`security/ssrfGuard.ts`（已按 IPv6 数值分组解析内嵌 IPv4）与
 * `adapters/sandbox/networkEgressGuard.ts`（只有 `^::1$` / `^fe80:` / `^fc..` / `^fd..` 几条前缀正则）。
 * 后者因此**漏掉 IPv4-mapped 写法**：`http://[::ffff:169.254.169.254]/` 在出站守卫眼里既不是
 * `169.254.*`（点分正则不匹配）也不是 `fc/fd/fe80` ⇒ 「元数据一律拒绝」的声明在该写法下不成立。
 * 两份实现的分叉已经造成过一次真实缺口，故合并为一份、由两侧共用。
 *
 * ## 覆盖形态（安全优先，宁可多判一层）
 *
 * IPv4：按调用方传入的 CIDR 网段表判定。**本模块不再内置网段表**（用户指令：不在代码里硬编码，
 * 方便以后维护）——默认表在 `defaults/ssrf.json`，由 `security/ssrfPolicy.ts` 读出并随策略注入；
 * 出厂默认覆盖 0/8、10/8、100.64/10、127/8、169.254/16、172.16/12、192.0.0/24、192.168/16、
 * 198.18/15、224/4、240/4。
 * IPv6：环回 `::1`、未指定 `::`、ULA `fc00::/7`、链路本地 `fe80::/10`、组播 `ff00::/8`，
 * 以及**内嵌 IPv4** 的四种形态——IPv4-mapped `::ffff:0:0/96`（含尾部点分写法）、
 * IPv4-compatible `::/96`、NAT64 `64:ff9b::/96`、6to4 `2002::/16`；内嵌 IPv4 同样按传入网段表判定。
 */

/**
 * IpAddress —— 由本文件原顶层函数归并而来（每个方法对应一个原函数，语义与签名逐字保留）。
 */
export class IpAddress {
  /**
   * IPv4 点分十进制转 32 位整数。
   * @param ip 点分十进制 IPv4
   * @returns 32 位无符号整数；非法输入返回 null
   */
  public static ipv4ToInt(ip: string): number | null {
    const parts = ip.split('.');
    if (parts.length !== 4) {
      return null;
    }
    let value = 0;
    for (const part of parts) {
      if (!/^\d{1,3}$/.test(part)) {
        return null;
      }
      // 2026-11-11 审计 P2：前导零八位组按 inet_aton 是**八进制**（`0177` = 127），
      // 本实现按十进制读会判成 177（公网）放行——SSRF 判定与真实解析分叉即绕过。
      // 与 Web 十进制口径一致：拒绝多字节前导零（保留 "0" 本身）。
      if (part.length > 1 && part.startsWith('0')) {
        return null;
      }
      const n = Number(part);
      if (n > 255) {
        return null;
      }
      value = value * 256 + n;
    }
    return value;
  }

  /**
   * IPv4 是否落在给定私有/保留网段表内。
   * @param ip 点分十进制 IPv4
   * @param cidrs 网段表（**必传**：默认表在 `defaults/ssrf.json`，由调用方经策略注入；
   *   此前这里的默认参数使配置化的 `ssrfPolicy.ipv4Blocks` 在 IPv6 内嵌路径上被静默绕过）
   * @returns 命中任一 CIDR 为 true；不可解析时**fail-closed 返回 true**
   */
  public static isPrivateIpv4(ip: string, cidrs: readonly (readonly [string, number])[]): boolean {
    const value = IpAddress.ipv4ToInt(ip);
    if (value === null) {
      return true;
    }
    for (const [base, bits] of cidrs) {
      const baseValue = IpAddress.ipv4ToInt(base);
      if (baseValue === null) {
        continue;
      }
      const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
      if ((value & mask) >>> 0 === (baseValue & mask) >>> 0) {
        return true;
      }
    }
    return false;
  }

  /**
   * 把「尾部点分 IPv4」的混合写法展开为纯十六进制分组（`::ffff:169.254.169.254` → `::ffff:a9fe:a9fe`）。
   * @param ip IPv6 字面量（可能带点分尾巴）
   * @returns 纯十六进制 IPv6 字面量；无点分尾巴或数值非法时原样返回
   */
  public static expandTrailingIpv4(ip: string): string {
    const m = /^(.*:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
    if (m === null) {
      return ip;
    }
    // 2026-11-12 审计 P1（M52）：前导零按十进制读会把八进制形字面量判成公网
    // （`::ffff:0177.000.000.001` → 177.0.0.1 放行，真解析器按 inet_aton 语义是 127.0.0.1）
    // ——与 ipv4ToInt 的同类修复（2026-11-11）口径一致：带前导零的多位八进制组一律拒绝。
    // 结构不可达：正则的 4 个捕获组在 match 非空时必有值（noUncheckedIndexedAccess 的防御回退）。
    /* v8 ignore next */
    const parts = [m[2] ?? '', m[3] ?? '', m[4] ?? '', m[5] ?? ''];
    if (parts.some((part) => part.length > 1 && part.startsWith('0'))) {
      return ip;
    }
    const nums = parts.map((x) => Number.parseInt(x, 10));
    if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return ip;
    }
    // 结构不可达：parts 由 4 个已校验元素构成 ⇒ 下标 0/1 恒有值。
    /* v8 ignore next */
    const hi = ((nums[0] ?? 0) * 256 + (nums[1] ?? 0)).toString(16);
    // 结构不可达：同上，下标 2/3 恒有值。
    /* v8 ignore next */
    const lo = ((nums[2] ?? 0) * 256 + (nums[3] ?? 0)).toString(16);
    // 结构不可达：正则第 1 组在 match 非空时必有值。
    /* v8 ignore next */
    return `${m[1] ?? ''}${hi}:${lo}`;
  }

  /**
   * 解析 IPv6 为 8 组 16 位整数（支持 `::` 缩写与 `%zone` 后缀）。
   * @param ip IPv6 字面量
   * @returns 8 组整数；不可解析返回 null
   */
  public static parseIpv6Groups(ip: string): number[] | null {
    // 结构不可达：String.split 恒返回至少一个元素。
    /* v8 ignore next */
    const clean = (ip.split('%')[0] ?? ip).toLowerCase();
    const halves = clean.split('::');
    if (halves.length > 2) {
      return null;
    }
    const parseSide = (part: string): number[] | null => {
      if (part === '') {
        return [];
      }
      const out: number[] = [];
      for (const group of part.split(':')) {
        if (!/^[0-9a-f]{1,4}$/.test(group)) {
          return null;
        }
        out.push(Number.parseInt(group, 16));
      }
      return out;
    };
    // 结构不可达：halves 由 split 产生 ⇒ 首元素恒存在。
    /* v8 ignore next */
    const left = parseSide(halves[0] ?? '');
    // 结构不可达：halves.length === 2 时第二元素恒存在。
    /* v8 ignore next */
    const right = parseSide(halves.length === 2 ? (halves[1] ?? '') : '');
    if (left === null || right === null) {
      return null;
    }
    if (halves.length === 1) {
      return left.length === 8 ? left : null;
    }
    const fill = 8 - left.length - right.length;
    if (fill < 0) {
      return null;
    }
    return [...left, ...new Array<number>(fill).fill(0), ...right];
  }

  /**
   * 从 IPv6 字面量中取出**内嵌的 IPv4**（点分十进制）；无内嵌返回 null。
   * @param ip 已去方括号、已小写的 IPv6 字面量
   * @returns 内嵌 IPv4 的点分十进制形式；无内嵌或不可解析时为 null
   */
  public static embeddedIpv4(ip: string): string | null {
    const groups = IpAddress.parseIpv6Groups(IpAddress.expandTrailingIpv4(ip));
    if (groups === null) {
      return null;
    }
    const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups;
    const dotted = (hi: number, lo: number): string =>
      `${String(hi >> 8)}.${String(hi & 0xff)}.${String(lo >> 8)}.${String(lo & 0xff)}`;
    const mapped =
      g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && (g5 === 0xffff || g5 === 0);
    if (mapped) {
      return dotted(g6, g7);
    }
    if (g0 === 0x64 && g1 === 0xff9b) {
      return dotted(g6, g7); // NAT64
    }
    if (g0 === 0x2002) {
      return dotted(g1, g2); // 6to4
    }
    return null;
  }

  /**
   * IPv6 是否属于需屏蔽的本机/私有地址（含内嵌 IPv4 的等价写法）。
   * @param ip IPv6 字面量（可带方括号）
   * @param cidrs IPv4 网段表（**必传**）：内嵌 IPv4 的判定必须与纯 IPv4 路径同一张表，
   *   否则「配置了 ipv4Blocks 却仍按出厂网段拦 `[::ffff:10.0.0.1]`」这类双口径会长期潜伏
   * @returns 需要屏蔽为 true；不可解析时 **fail-closed 返回 true**
   */
  public static isPrivateIpv6(ip: string, cidrs: readonly (readonly [string, number])[]): boolean {
    const lower = ip.toLowerCase().replace(/^\[|\]$/g, '');
    if (lower === '::1' || lower === '::') {
      return true;
    }
    const embedded = IpAddress.embeddedIpv4(lower);
    if (embedded !== null) {
      return IpAddress.isPrivateIpv4(embedded, cidrs);
    }
    const groups = IpAddress.parseIpv6Groups(lower);
    if (groups === null) {
      return true; // 解析不了 ⇒ fail-closed（宁可拦错不可漏放）
    }
    // 结构不可达：parseIpv6Groups 非空时恒返回 8 组。
    /* v8 ignore next */
    const h0 = groups[0] ?? 0;
    if ((h0 & 0xfe00) === 0xfc00) {
      return true; // fc00::/7 唯一本地
    }
    if ((h0 & 0xffc0) === 0xfe80) {
      return true; // fe80::/10 链路本地
    }
    if ((h0 & 0xff00) === 0xff00) {
      return true; // ff00::/8 组播
    }
    return false;
  }
}
