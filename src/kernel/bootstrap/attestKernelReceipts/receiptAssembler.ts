import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { AuditPack } from "../../../contracts/ports/receipts/auditPack.ts";
import type { SignedReceiptSummary } from '../../../contracts/ports/receipts/receiptSummary/signedReceiptSummary.ts';
import { JoseReceiptSigner } from '../../receipts/anchors/joseSigner/joseReceiptSigner.ts';
import { AuditPacks } from '../../receipts/auditPack/auditPacks.ts';
import type { ReceiptSigner } from "../../receipts/receiptChain.ts";
import { ReceiptChain } from "../../receipts/receiptChain.ts";
import { ActionReceiptRecorder } from '../attestKernelEventPorts/actionReceiptRecorder.ts';
import type { ReceiptsBundle } from "../attestKernelReceipts/receiptsBundle.ts";
import { AttestKernelSupport } from "../attestKernelSupport.ts";
import type { AttestKernelReceiptBundle } from '../attestKernelTypes/attestKernelReceiptBundle.ts';
import type { AttestKernelReceiptOptions } from '../attestKernelTypes/attestKernelReceiptOptions.ts';
import type { AttestKernelReceiptsHandle } from '../attestKernelTypes/attestKernelReceiptsHandle.ts';
import { ReceiptStore } from '../receiptPersistence/receiptStore.ts';
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';

/**
 * 回执装配器：把 `receipts` 选项变成「链 + 观察者 + 句柄 + 证书目录」。
 *
 * 从 `AttestKernel` 抽出的原因：回执持久化/签名器/离线复核是一条独立的失败域，与「怎么装
 * 工作台/MCP」无关；拆开后 `AttestKernel.create` 只做顺序编排，不必携带 250 行回执细节。
 */
export class ReceiptAssembler {
  // 私有构造器：纯静态类禁止实例化——没有任何实例构造路径，v8 函数计数恒为未执行。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 解析回执开关：`false` 关闭；`true`/缺省 = 全默认（签名 + 自动工具回执）。
   * @param input 入参。
   * @returns 选项；关闭时为 undefined。
   */
  public static resolveOptions(
    input: AttestKernelReceiptOptions | boolean | undefined,
  ): AttestKernelReceiptOptions | undefined {
    if (input === false) return undefined;
    if (input === undefined || input === true) return {};
    return input;
  }

  /**
   * 构造回执链与句柄。
   * @param options 回执选项。
   * @param workspaceRoot 工作区根。
   * @returns 句柄 + 观察者 + 签名器 + 证书目录。
   */
  public static async build(
    options: AttestKernelReceiptOptions,
    workspaceRoot: string,
  ): Promise<ReceiptsBundle> {
    if (options.sign === false && options.signer !== undefined) {
      throw new AttestError(ErrorCode.NOT_CONFIGURED, 
        `AttestKernel: receipts.sign=false 与 receipts.signer 互斥——要么不签名（signature:null），` +
          `要么注入签名器；两条同时给会让「回执到底签没签」取决于实现顺序，不做静默取舍。`,
      );
    }
    const issuerId = options.issuerId ?? 'attestkern';
    const sign = options.sign !== false;
    if (!sign && options.certificates !== undefined && options.certificates !== false) {
      throw new AttestError(ErrorCode.NOT_CONFIGURED, 
        `AttestKernel: receipts.certificates 与 receipts.sign=false 互斥——` +
          `未签名证书无法证明来源，不产出「看起来像证明」的文件。`,
      );
    }
    const paths =
      options.persist === undefined || options.persist === false
        ? undefined
        : ReceiptStore.paths(options.persist, workspaceRoot, issuerId);
    // 启动巡检与接管都**流式**读档（2026-11-10 峰值收尾）：不物化全链数组。
    // 巡检前先自愈撕裂尾行：否则掉电留下的半截行会让 inspect 先抛错，构造函数里的自愈永远轮不到。
    if (paths !== undefined) {
      ReceiptStore.repair(paths.receiptsPath);
    }
    const history =
      paths === undefined
        ? { count: 0, hasSigned: false }
        : ReceiptStore.inspect(paths.receiptsPath);
    const hasSignedHistory = history.hasSigned;
    // 未持久化时 `history` 恒为 `{count:0,hasSigned:false}` ⇒ 此处 paths 必已定义，
    // 直接读路径（不再保留「(内存)」占位分支——那是结构上不可达的兜底）。
    if (!sign && paths !== undefined && hasSignedHistory) {
      throw new AttestError(ErrorCode.NOT_CONFIGURED, 
        `回执存档含签名回执（${paths.receiptsPath}），但本次 receipts.sign=false：` +
          `拒绝在已签名链上追加未签名回执（审计语义会静默降级）。`,
      );
    }
    const signer = await ReceiptAssembler.resolveSigner(
      options,
      sign,
      paths,
      hasSignedHistory,
      issuerId,
    );
    const chain = new ReceiptChain({
      issuerId,
      ...(signer === undefined ? {} : { signer }),
      ...(options.anchor === undefined ? {} : { anchor: options.anchor }),
      ...(paths === undefined ? {} : { persistPath: paths.receiptsPath }),
      ...(history.count === 0 ? {} : { previousPath: paths?.receiptsPath }),
    });
    const trustStore = ReceiptAssembler.trustStoreOf(signer);
    // 有信任根时对既有链做一次离线复核：签名被改/前驱断裂在这里就红，而不是等到导出后。
    if (history.count > 0 && Object.keys(trustStore).length > 0 && paths !== undefined) {
      const verdict = AuditPacks.verifyFile(paths.receiptsPath, issuerId, trustStore);
      if (!verdict.ok) {
        throw new AttestError(ErrorCode.INTERNAL_ERROR, 
          `回执存档复核失败（${String(paths.receiptsPath)}）：` +
            verdict.problems.map((problem) => `${problem.code}@${String(problem.seq)}`).join(' / '),
        );
      }
    }
    const certificatesDir = ReceiptAssembler.resolveCertificatesDir(
      options.certificates,
      options.persist,
      workspaceRoot,
      issuerId,
    );
    // 回执落盘由 `ReceiptChain` 自己完成（persistPath），不再使用独立 appender：
    // 两份写者会让「内存链尾 / 存档条数」出现两个时间点，破坏导出条数校验。
    const recorder = new ActionReceiptRecorder(chain, options.toolCalls !== false);
    const packOf = (): AuditPack => ({
      issuerId,
      exportedAt: new Date().toISOString(),
      receipts: chain.export(),
    });
    const exportBundle = async (directory?: string): Promise<AttestKernelReceiptBundle> => {
      // 导出前先把在飞回执写完（chain.append 已保证落盘顺序，flush 等待队列收尾）。
      await recorder.flush();
      const stamp = AttestKernelSupport.stamp();
      const target =
        directory === undefined
          ? join(
              workspaceRoot,
              '.attestkern',
              'audit-bundles',
              `${AttestKernelSupport.safeFilePart(issuerId)}-${stamp}`,
            )
          : resolve(directory);
      await mkdir(target, { recursive: true });
      const pack = packOf();
      const packPath = join(target, 'pack.json');
      const trustPath = join(target, 'trust.json');
      await writeFile(packPath, `${JSON.stringify(pack, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      });
      await writeFile(
        trustPath,
        `${JSON.stringify(ReceiptAssembler.trustStoreOf(signer), null, 2)}\n`,
        { encoding: 'utf8', mode: 0o600 },
      );
      if (signer === undefined) {
        return { directory: target, packPath, trustPath };
      }
      const summary = await chain.signSummary();
      const summaryPath = join(target, 'summary.json');
      await writeFile(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      });
      return { directory: target, packPath, trustPath, summaryPath };
    };
    const handle: AttestKernelReceiptsHandle = {
      chain,
      issuerId,
      signed: signer !== undefined,
      anchored: options.anchor !== undefined,
      persisted: paths !== undefined,
      certificates: certificatesDir !== undefined,
      ...(paths === undefined ? {} : { receiptsPath: paths.receiptsPath }),
      ...(certificatesDir === undefined ? {} : { certificatesPath: certificatesDir }),
      ...(paths === undefined || signer === undefined ? {} : { keyPath: paths.keyPath }),
      flush: async () => {
        await recorder.flush();
      },
      pack: packOf,
      signSummary: (): Promise<SignedReceiptSummary> => chain.signSummary(),
      trustStore: () => ReceiptAssembler.trustStoreOf(signer),
      exportBundle,
    };
    return { handle, recorder, signer, certificatesDir };
  }

  /**
   * 解析执行证书目录：`false/undefined` 关闭；`true` 用「回执存档旁 certificates/」或
   * `<workspace>/.attestkern/certificates`；字符串视为显式目录。
   * @param option `receipts.certificates`。
   * @param persist 回执持久化选项。
   * @param workspaceRoot 工作区根。
   * @param issuerId 链身份。
   * @returns 绝对目录；关闭时为 undefined。
   */
  private static resolveCertificatesDir(
    option: AttestKernelReceiptOptions['certificates'],
    persist: AttestKernelReceiptOptions['persist'],
    workspaceRoot: string,
    issuerId: string,
  ): string | undefined {
    if (option === undefined || option === false) return undefined;
    if (typeof option === 'string' && option.trim() !== '') return resolve(option);
    if (persist !== undefined && persist !== false) {
      return join(
        dirname(ReceiptStore.paths(persist, workspaceRoot, issuerId).receiptsPath),
        'certificates',
      );
    }
    return join(workspaceRoot, '.attestkern', 'certificates');
  }

  /**
   * 解析签名器：显式注入 > 持久化密钥 > 现场生成；有签名历史且密钥缺失时拒绝新建密钥。
   * @param options 回执选项。
   * @param sign 是否签名。
   * @param paths 持久化路径（未持久化时 undefined）。
   * @param hasSignedHistory 既有存档是否含签名回执。
   * @param issuerId 链身份。
   * @returns 签名器；不签名时为 undefined。
   */
  private static async resolveSigner(
    options: AttestKernelReceiptOptions,
    sign: boolean,
    paths: ReturnType<typeof ReceiptStore.paths> | undefined,
    hasSignedHistory: boolean,
    issuerId: string,
  ): Promise<ReceiptSigner | undefined> {
    if (!sign) return undefined;
    if (options.signer !== undefined) return options.signer;
    const kid = `${issuerId}-ed25519`;
    if (paths !== undefined) {
      const existing = ReceiptStore.readKey(paths.keyPath);
      if (existing !== undefined) {
        return JoseReceiptSigner.create({ kid, privateKey: existing });
      }
      if (hasSignedHistory) {
        throw new AttestError(ErrorCode.INVALID_ARGUMENT, 
          `回执存档含签名回执，但签名密钥缺失: ${String(paths.keyPath)}——` +
            `拒绝新建密钥冒充原签发身份（请恢复密钥，或显式注入原 signer）`,
        );
      }
      return JoseReceiptSigner.create({ kid, privateKey: ReceiptStore.createKey(paths.keyPath) });
    }
    return JoseReceiptSigner.create({ kid });
  }

  /**
   * 自签场景的信任根（自定义 signer 无公开公钥导出面，返回空表——如实不冒充已验签）。
   * @param signer 签名器。
   * @returns `{ [kid]: SPKI PEM }` 或空表。
   */
  private static trustStoreOf(
    signer: ReceiptSigner | undefined,
  ): Readonly<Record<string, string>> {
    return signer instanceof JoseReceiptSigner ? { [signer.kid]: signer.publicSpki() } : {};
  }
}
