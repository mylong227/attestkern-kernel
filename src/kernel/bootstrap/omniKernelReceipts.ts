import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { AuditPack } from '../../contracts/ports/receipts/auditPack.ts';
import type { SignedReceiptSummary } from '../../contracts/ports/receipts/receiptSummary.ts';
import type { ReceiptSigner } from '../receipts/receiptChain.ts';
import type {
  OmniKernelReceiptBundle,
  OmniKernelReceiptOptions,
  OmniKernelReceiptsHandle,
} from './omniKernelTypes.ts';
import { ReceiptChain } from '../receipts/receiptChain.ts';
import { AuditPacks } from '../receipts/auditPack.ts';
import { JoseReceiptSigner } from '../receipts/anchors/joseSigner.ts';
import { ReceiptStore } from './receiptPersistence.ts';
import { ActionReceiptRecorder } from './omniKernelEventPorts.ts';
import { OmniKernelSupport } from './omniKernelSupport.ts';
import { KernelTexts } from '../util/kernelTexts.ts';

/** 回执装配结果：对外句柄 + 内部观察者。 */
export interface ReceiptsBundle {
  readonly handle: OmniKernelReceiptsHandle;
  readonly recorder: ActionReceiptRecorder;
  readonly signer: ReceiptSigner | undefined;
  readonly certificatesDir: string | undefined;
}

/**
 * 回执装配器：把 `receipts` 选项变成「链 + 观察者 + 句柄 + 证书目录」。
 *
 * 从 `OmniKernel` 抽出的原因：回执持久化/签名器/离线复核是一条独立的失败域，与「怎么装
 * 工作台/MCP」无关；拆开后 `OmniKernel.create` 只做顺序编排，不必携带 250 行回执细节。
 */
export class ReceiptAssembler {
  private constructor() {}

  /**
   * 解析回执开关：`false` 关闭；`true`/缺省 = 全默认（签名 + 自动工具回执）。
   * @param input 入参。
   * @returns 选项；关闭时为 undefined。
   */
  public static resolveOptions(
    input: OmniKernelReceiptOptions | boolean | undefined,
  ): OmniKernelReceiptOptions | undefined {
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
    options: OmniKernelReceiptOptions,
    workspaceRoot: string,
  ): Promise<ReceiptsBundle> {
    if (options.sign === false && options.signer !== undefined) {
      throw new Error(
        KernelTexts.get('omniKernelReceipts.build.error.1') +
          KernelTexts.get('omniKernelReceipts.build.error.2'),
      );
    }
    const issuerId = options.issuerId ?? 'omnikernel';
    const sign = options.sign !== false;
    if (!sign && options.certificates !== undefined && options.certificates !== false) {
      throw new Error(
        KernelTexts.get('omniKernelReceipts.build.error.3') +
          KernelTexts.get('omniKernelReceipts.build.error.4'),
      );
    }
    const paths =
      options.persist === undefined || options.persist === false
        ? undefined
        : ReceiptStore.paths(options.persist, workspaceRoot, issuerId);
    const previous = paths === undefined ? [] : ReceiptStore.load(paths.receiptsPath);
    const hasSignedHistory = previous.some((receipt) => receipt.signature !== null);
    if (!sign && hasSignedHistory) {
      throw new Error(
        KernelTexts.get('omniKernelReceipts.build.error.5', { arg0: String(paths?.receiptsPath ?? KernelTexts.get('omniKernelReceipts.build.text.1')) }) +
          KernelTexts.get('omniKernelReceipts.build.error.6'),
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
      ...(previous.length === 0 ? {} : { previous }),
    });
    const trustStore = ReceiptAssembler.trustStoreOf(signer);
    // 有信任根时对既有链做一次离线复核：签名被改/前驱断裂在这里就红，而不是等到导出后。
    if (previous.length > 0 && Object.keys(trustStore).length > 0) {
      const verdict = AuditPacks.verify(
        { issuerId, exportedAt: new Date().toISOString(), receipts: previous },
        trustStore,
      );
      if (!verdict.ok) {
        throw new Error(
          KernelTexts.get('omniKernelReceipts.build.error.7', { arg0: String(paths?.receiptsPath ?? KernelTexts.get('omniKernelReceipts.build.text.2')) }) +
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
    const exportBundle = async (directory?: string): Promise<OmniKernelReceiptBundle> => {
      // 导出前先把在飞回执写完（chain.append 已保证落盘顺序，flush 等待队列收尾）。
      await recorder.flush();
      const stamp = OmniKernelSupport.stamp();
      const target =
        directory === undefined
          ? join(
              workspaceRoot,
              '.omniharness',
              'audit-bundles',
              `${OmniKernelSupport.safeFilePart(issuerId)}-${stamp}`,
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
    const handle: OmniKernelReceiptsHandle = {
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
   * `<workspace>/.omniharness/certificates`；字符串视为显式目录。
   * @param option `receipts.certificates`。
   * @param persist 回执持久化选项。
   * @param workspaceRoot 工作区根。
   * @param issuerId 链身份。
   * @returns 绝对目录；关闭时为 undefined。
   */
  private static resolveCertificatesDir(
    option: OmniKernelReceiptOptions['certificates'],
    persist: OmniKernelReceiptOptions['persist'],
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
    return join(workspaceRoot, '.omniharness', 'certificates');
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
    options: OmniKernelReceiptOptions,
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
        throw new Error(
          KernelTexts.get('omniKernelReceipts.resolveSigner.error.1', { arg0: String(paths.keyPath) }) +
            KernelTexts.get('omniKernelReceipts.resolveSigner.error.2'),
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
