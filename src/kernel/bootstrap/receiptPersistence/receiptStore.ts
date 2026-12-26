import { createPrivateKey, generateKeyPairSync, type KeyObject } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { ActionReceipt } from "../../../contracts/ports/receipts/actionReceipt.ts";
import { ErrorMessage } from "../../../foundation/errorMessage.ts";
import { JsonlLines } from "../../util/jsonlLines.ts";
import { DurableJsonlAppender } from "../../util/durableJsonlAppender.ts";
import type { ReceiptPaths } from "../receiptPersistence/receiptPaths.ts";
import type { ReceiptPersistOptions } from "../receiptPersistence/receiptPersistOptions.ts";
import { DEFAULT_DIR } from "./receiptPersistenceValues.ts";
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';

export class ReceiptStore {
  private readonly lines = new JsonlLines();
  private readonly files: Pick<typeof import('node:fs'), 'chmodSync' | 'existsSync' | 'mkdirSync' | 'readFileSync' | 'writeFileSync'>;
  private readonly generate: () => KeyObject;
  private readonly appender: (path: string) => Pick<DurableJsonlAppender, 'repairSync'>;

  public constructor(
    files: ReceiptStore['files'] = { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync },
    generate: () => KeyObject = () => generateKeyPairSync('ed25519').privateKey,
    appender: ReceiptStore['appender'] = (path) => new DurableJsonlAppender(path),
  ) {
    this.files = files;
    this.generate = generate;
    this.appender = appender;
  }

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
  // 互斥性：`directory` 为 undefined ⇔ `receiptsPath` 已定义（上面三元的两个分支互补），
  // 故走到 ?? 右侧时 directory 必已定义——断言只为去掉不可达的目录兜底。
  const file = receiptsPath ?? join(directory as string, `${ReceiptStore.safeName(issuerId)}.jsonl`);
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
  public load(path: string): readonly ActionReceipt[] {
    const out: ActionReceipt[] = [];
    this.forEach(path, (receipt) => {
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
  public forEach(path: string, onReceipt: (receipt: ActionReceipt) => void): void {
    if (!this.files.existsSync(path)) return;
    let lineNo = 0;
    try {
      this.lines.forEach(path, (raw) => {
        lineNo += 1;
        const line = raw.trim();
        if (line === '') return;
        // 撕裂尾行自愈标记：不得当业务回执解析（否则自愈后的存档反而拒绝启动）。
        if (DurableJsonlAppender.isTombstone(line)) return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch (error) {
          throw new AttestError(ErrorCode.INVALID_ARGUMENT, 
            `回执存档损坏: ${String(path)} 第 ${String(lineNo)} 行不是合法 JSON（${String(ErrorMessage.of(error))}）——` +
              `审计链拒绝跳过坏行`,
          );
        }
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          throw new AttestError(ErrorCode.STORAGE_CORRUPT, `回执存档损坏: ${String(path)} 第 ${String(lineNo)} 行不是回执对象`);
        }
        onReceipt(parsed as ActionReceipt);
      });
    } catch (error) {
      if (error instanceof Error && error.message.includes(path)) throw error;
      throw new AttestError(ErrorCode.INTERNAL_ERROR, 
        `读取回执存档失败: ${String(path)}（${String(ErrorMessage.of(error))}）`,
      );
    }
  }

  /**
   * 读取前自愈撕裂尾行（掉电/ENOSPC 留下的半截行）。
   *
   * 必须在 `inspect`/`forEach` 之前调用：旧启动顺序是「先逐行 JSON.parse 巡检、后构造
   * ReceiptChain（自愈在构造函数里）」，半截尾行会让巡检先抛错，自愈永远轮不到。
   * @param path JSONL 路径；不存在时 no-op。
   * @returns 无返回值（修复失败原样上抛，不静默）。
   */
  public repair(path: string): void {
    this.appender(path).repairSync();
  }

  /**
   * 流式巡检存档：条数 + 是否含签名回执（启动分流用，不物化数组）。
   * @param path JSONL 路径；不存在返回 `{count:0, hasSigned:false}`。
   * @returns 巡检结果。
   */
  public inspect(path: string): { readonly count: number; readonly hasSigned: boolean } {
    let count = 0;
    let hasSigned = false;
    this.forEach(path, (receipt) => {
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
  public readKey(path: string): KeyObject | undefined {
  let pem: string;
  try {
    pem = this.files.readFileSync(path, 'utf8');
  } catch (error) {
    if (ReceiptStore.isNotFound(error)) return undefined;
    throw new AttestError(ErrorCode.INTERNAL_ERROR, `读取回执签名密钥失败: ${String(path)}（${String(ErrorMessage.of(error))}）`);
  }
  try {
    return createPrivateKey(pem);
  } catch (error) {
    throw new AttestError(ErrorCode.INTERNAL_ERROR, `回执签名密钥不可解析: ${String(path)}（${String(ErrorMessage.of(error))}）`);
  }
  }

/**
 * 创建并落盘签名私钥（0600；并发首启用 `wx` 保证只有一个赢家，另一个读回）。
 * @param path PKCS#8 PEM 路径。
 * @returns 私钥 KeyObject。
 * @throws Error 目录/写入失败，或并发赢家写出的文件不可读时抛出。
 */
  /** 创建并落盘签名私钥（0600；并发首启用 `wx` 保证只有一个赢家，另一个读回）。 */
  public createKey(path: string): KeyObject {
  const privateKey = this.generate();
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  this.files.mkdirSync(dirname(path), { recursive: true });
  try {
    // mode 0o600 仅 POSIX 生效；Windows 上由 ACL 决定。
  this.files.writeFileSync(path, pem, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  } catch (error) {
    if ((error as { code?: unknown }).code === 'EEXIST') {
      const existing = this.readKey(path);
      // 竞态：EEXIST 后、readKey 前文件被删 ⇒ readKey 返 undefined；重抛原始 EEXIST 错误。
      /* v8 ignore next 2 */
      if (existing === undefined) throw error;
      return existing;
    }
    throw new AttestError(ErrorCode.INTERNAL_ERROR, `写入回执签名密钥失败: ${String(path)}（${String(ErrorMessage.of(error))}）`);
  }
  // 平台：chmod 在 Windows 上语义有限，失败吞掉；CI 无法构造该失败
  try {
    this.files.chmodSync(path, 0o600);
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
