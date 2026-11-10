/**
 * 回执持久化（M11 闭环）：把「自动回执」从进程内内存升级为**可跨重启续写的审计链**。
 *
 * ## 文件布局
 *
 * - 回执存档：`<dir>/<issuerId>.jsonl`，一行一条 `ActionReceipt`（append-only）；
 * - 签名密钥：`<dir>/<issuerId>.jsonl.key.pem`（PKCS#8 PEM，0600；**私钥，勿提交仓库**）。
 *
 * ## 诚实边界
 *
 * - 续链的合法性由 `ReceiptChain.adopt` 逐条校验（同 issuer / seq 连续 / 前驱相接）；
 *   损坏的存档直接抛错，不跳过、不截断、不「尽力修复」。
 * - 有签名的历史回执但密钥文件丢失 ⇒ 抛错（不生成新钥覆盖旧身份，也不静默改 issuer）。
 * - 本模块只负责**写**；复核仍用 `AuditPacks.verify` / `scripts/verifyReceipts.mjs`。
 */
import { ErrorMessage } from '../util/errorMessage.ts';
import { appendFile, mkdir } from 'node:fs/promises';
import { createPrivateKey, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { ActionReceipt } from '../../contracts/ports/receipts/actionReceipt.ts';
import { KernelTexts } from '../util/kernelTexts.ts';
import { JsonlLines } from '../util/jsonlLines.ts';

/** 持久化选项（`receipts.persist` 的对象形态）。 */
export interface ReceiptPersistOptions {
  /** 存档目录（回执 JSONL 与密钥同目录；缺省 `<workspace>/.omniharness/receipts`）。 */
  readonly dir?: string | undefined;
  /** 直接指定回执 JSONL 路径（优先于 `dir`）。 */
  readonly path?: string | undefined;
  /** 直接指定签名私钥路径（缺省 `<回执文件>.key.pem`）。 */
  readonly keyPath?: string | undefined;
}

/** 解析后的文件路径。 */
export interface ReceiptPaths {
  readonly receiptsPath: string;
  readonly keyPath: string;
}

/** 缺省目录（相对 workspaceRoot）。 */
const DEFAULT_DIR = join('.omniharness', 'receipts');

export class ReceiptStore {
  private constructor() {}

  /** 解析 `receipts.persist` 为具体路径。 */
  public static paths(
  option: true | string | ReceiptPersistOptions,
  workspaceRoot: string,
  issuerId: string,
): ReceiptPaths {
  let receiptsPath: string | undefined;
  let object: ReceiptPersistOptions = {};
  if (option === true) {
    receiptsPath = undefined;
  } else if (typeof option === 'string') {
    const resolved = resolve(option);
    receiptsPath = resolved.endsWith('.jsonl') ? resolved : undefined;
    object = resolved.endsWith('.jsonl') ? {} : { dir: resolved };
  } else {
    object = option;
    receiptsPath = option.path === undefined ? undefined : resolve(option.path);
  }
  const directory =
    object.dir === undefined
      ? receiptsPath === undefined
        ? join(workspaceRoot, DEFAULT_DIR)
        : undefined
      : resolve(object.dir);
  const file = receiptsPath ?? join(directory ?? join(workspaceRoot, DEFAULT_DIR), `${ReceiptStore.safeName(issuerId)}.jsonl`);
  return {
    receiptsPath: file,
    keyPath: object.keyPath === undefined ? `${file}.key.pem` : resolve(object.keyPath),
  };
  }

/**
 * 读取既有回执存档（逐行 JSON；坏行 fail-closed）。
 * @param path JSONL 路径；不存在返回空数组（首次启动）。
 * @returns 回执数组（链序）。
 * @throws Error 文件存在但任一行非法 JSON / 非对象时抛出（带行号）。
 */
  /** 读取既有回执存档（逐行 JSON；坏行 fail-closed）。 */
  public static load(path: string): readonly ActionReceipt[] {
    const out: ActionReceipt[] = [];
    ReceiptStore.forEach(path, (receipt) => {
      out.push(receipt);
    });
    return out;
  }

  /**
   * 逐行流式读取回执存档（2026-11-10 启动峰值收尾）：内存只保留当前行。
   * @param path JSONL 路径；不存在时直接返回（首次启动）。
   * @param onReceipt 每行回调。
   * @returns 无返回值。
   * @throws Error 任一行非法时抛出（带行号）。
   */
  public static forEach(path: string, onReceipt: (receipt: ActionReceipt) => void): void {
    if (!existsSync(path)) return;
    let lineNo = 0;
    try {
      JsonlLines.forEach(path, (raw) => {
        lineNo += 1;
        const line = raw.trim();
        if (line === '') return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch (error) {
          throw new Error(
            KernelTexts.get('receiptPersistence.load.error.2', { arg0: String(path), arg1: String(lineNo), arg2: String(ErrorMessage.of(error)) }) +
              KernelTexts.get('receiptPersistence.load.error.3'),
          );
        }
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          throw new Error(KernelTexts.get('receiptPersistence.load.error.4', { arg0: String(path), arg1: String(lineNo) }));
        }
        onReceipt(parsed as ActionReceipt);
      });
    } catch (error) {
      if (error instanceof Error && error.message.includes(path)) throw error;
      throw new Error(
        KernelTexts.get('receiptPersistence.load.error.1', {
          arg0: String(path),
          arg1: String(ErrorMessage.of(error)),
        }),
      );
    }
  }

  /**
   * 流式巡检存档：条数 + 是否含签名回执（启动分流用，不物化数组）。
   * @param path JSONL 路径；不存在返回 `{count:0, hasSigned:false}`。
   * @returns 巡检结果。
   */
  public static inspect(path: string): { readonly count: number; readonly hasSigned: boolean } {
    let count = 0;
    let hasSigned = false;
    ReceiptStore.forEach(path, (receipt) => {
      count += 1;
      if (receipt.signature !== null) hasSigned = true;
    });
    return { count, hasSigned };
  }

/**
 * 读取既有签名私钥。
 * @param path PEM 路径。
 * @returns KeyObject；文件不存在时 undefined（首次启动）。
 * @throws Error 文件存在但无法解析时抛出。
 */
  /** 读取既有签名私钥。 */
  public static readKey(path: string): KeyObject | undefined {
  let pem: string;
  try {
    pem = readFileSync(path, 'utf8');
  } catch (error) {
    if (ReceiptStore.isNotFound(error)) return undefined;
    throw new Error(KernelTexts.get('receiptPersistence.readKey.error.1', { arg0: String(path), arg1: String(ErrorMessage.of(error)) }));
  }
  try {
    return createPrivateKey(pem);
  } catch (error) {
    throw new Error(KernelTexts.get('receiptPersistence.readKey.error.2', { arg0: String(path), arg1: String(ErrorMessage.of(error)) }));
  }
  }

/**
 * 创建并落盘签名私钥（0600；并发首启用 `wx` 保证只有一个赢家，另一个读回）。
 * @param path PKCS#8 PEM 路径。
 * @returns 私钥 KeyObject。
 * @throws Error 目录/写入失败，或并发赢家写出的文件不可读时抛出。
 */
  /** 创建并落盘签名私钥（0600；并发首启用 `wx` 保证只有一个赢家，另一个读回）。 */
  public static createKey(path: string): KeyObject {
  const { privateKey } = generateKeyPairSync('ed25519');
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  mkdirSync(dirname(path), { recursive: true });
  try {
    // mode 0o600 仅 POSIX 生效；Windows 上由 ACL 决定。
  writeFileSync(path, pem, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  } catch (error) {
    if ((error as { code?: unknown }).code === 'EEXIST') {
      const existing = ReceiptStore.readKey(path);
      if (existing === undefined) throw error;
      return existing;
    }
    throw new Error(KernelTexts.get('receiptPersistence.createKey.error.1', { arg0: String(path), arg1: String(ErrorMessage.of(error)) }));
  }
  try {
    chmodSync(path, 0o600);
  } catch {
    // Windows 上 chmod 语义有限：写失败不阻断（mode 已在创建时给 0600）。
  }
  return privateKey;
  }

/**
 * issuerId → 安全文件名（去掉路径分隔符/空白；空则 `default`）。
 * @param issuerId 链身份。
 * @returns 文件名片段。
 */
    private static safeName(issuerId: string): string {
  const cleaned = issuerId.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._-]+/u, '');
  return cleaned === '' ? 'default' : cleaned;
  }

/**
 * ENOENT 判定（只认文件缺失，不把权限错误当首次启动）。
 * @param error 捕获异常。
 * @returns 是否 ENOENT。
 */
    private static isNotFound(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'ENOENT';
  }

}

/**
 * 回执追加器：串行 append 到 JSONL，确保链序与文件行序一致。
 *
 * 写失败只 reject 当前 append（由调用方告警），队列本身继续——不让一次磁盘抖动
 * 把后续可恢复的写入全部毒死；但缺失行会让下次启动 `adopt`/复核红灯（不静默）。
 */
export class ReceiptAppender {
  private tail: Promise<void> = Promise.resolve();
  private directoryReady = false;

  public constructor(private readonly path: string) {}

  /**
   * 追加一条回执（一行 JSON）。
   * @param receipt 已签发的回执。
   * @returns 写入完成；IO 失败时 reject。
   */
  public append(receipt: ActionReceipt): Promise<void> {
    const line = `${JSON.stringify(receipt)}\n`;
    const run = this.tail.then(async () => {
      if (!this.directoryReady) {
        await mkdir(dirname(this.path), { recursive: true });
        this.directoryReady = true;
      }
      await appendFile(this.path, line, { encoding: 'utf8', mode: 0o600 });
    });
    this.tail = run.catch(() => undefined);
    return run;
  }

  /**
   * 等待已排队的写入完成。
   * @returns 队列清空；单个写入失败已在 append 的 reject 中体现。
   */
  public flush(): Promise<void> {
    return this.tail;
  }
}

