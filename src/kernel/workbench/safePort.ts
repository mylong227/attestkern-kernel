import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/** Fetch 规范拒绝的坏端口：动态端口不能落到这些端口。 */
const BLOCKED_PORTS: ReadonlySet<number> = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95,
  101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179,
  389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601,
  636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566,
  6679, 6697, 10080,
]);

/** 回环临时端口探测器；创建时绑定端口分配器与坏端口判定。 */
export class SafePort {
  public constructor(
    private readonly allocate: (host: string) => Promise<number>,
    private readonly isBadPort: (port: number) => boolean = SafePort.isBlocked,
  ) {}

  /** Fetch 规范是否禁止该端口。 */
  public static isBlocked(port: number): boolean {
    if (port >= 6665 && port <= 6669) return true;
    return BLOCKED_PORTS.has(port);
  }

  /** 由系统分配并释放一个端口；生产探测使用临时监听，测试注入 fake。 */
  public async acquire(host: string): Promise<number> {
    for (let attempt = 0; attempt < 32; attempt += 1) {
      const port = await this.allocate(host);
      if (port > 0 && !this.isBadPort(port)) return port;
    }
    throw new AttestError(ErrorCode.NOT_READY, 'SAFE_PORT_UNAVAILABLE');
  }
}
