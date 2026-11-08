import {
  existsSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { AtomicFileWriter } from '../util/concurrency/atomicFileWriter.ts';
import { KernelTexts } from '../util/kernelTexts.ts';
import type { LongHorizonFeature, LongHorizonProtocolOptions } from './longHorizonProtocol.ts';

/** 功能清单文件名。 */
const FEATURES_FILE = 'features.json';
/** 进度日志文件名。 */
export const PROGRESS_FILE = 'progress.md';
/** 落盘 schema 版本。 */
const SCHEMA_VERSION = 1;
/** progress.md 体积上限：超过后保留后半段（append-only 不应无限增长）。 */
const MAX_PROGRESS_BYTES = 256 * 1024;
/** 功能清单的初始条目上限。 */
const MAX_SEED_FEATURES = 8;

/** `features.json` 的落盘形态（内部使用，读侧容错）。 */
export interface FeaturesFile {
  readonly schemaVersion: number;
  readonly slug: string;
  readonly title: string;
  readonly verifyCommand: string | undefined;
  readonly createdAt: string;
  readonly features: readonly LongHorizonFeature[];
}

/** 读 `features.json` 的原始结果。 */
export interface FeaturesRead {
  readonly exists: boolean;
  readonly corrupt: boolean;
  readonly data: FeaturesFile | undefined;
}

/** 状态件存储所需的最小输入（与协议选项解耦，便于单测注入）。 */
export interface LongHorizonStateStoreInput {
  /** 任务目录绝对路径（未初始化时为空串）。 */
  readonly directory: string;
  /** slug 是否合法。 */
  readonly valid: boolean;
  /** 任务 slug。 */
  readonly slug: string;
  /** 标题/验证命令/种子功能/可注入时钟。 */
  readonly options: LongHorizonProtocolOptions;
}

/**
 * 长时程任务**状态件存储**（从 `LongHorizonProtocol` 拆出的文件 IO 层）。
 *
 * 职责只有一件：把 `features.json` / `progress.md` 读成容错数据、把数据原子写回。
 * 读永远不抛（缺失/损坏收敛为空/`corrupt`），写走共享 `AtomicFileWriter`；
 * 协议层只负责「什么时候读/写、primer 怎么渲染」，不再关心 BOM、损坏备份、UTF-8 字节裁剪。
 */
export class LongHorizonStateStore {
  /** 任务目录绝对路径。 */
  private readonly directory: string;
  /** slug 是否合法（不合法时所有路径操作返回 undefined）。 */
  private readonly valid: boolean;
  /** 任务 slug。 */
  private readonly slug: string;
  /** 构造参数（种子/标题/验证命令/时钟）。 */
  private readonly options: LongHorizonProtocolOptions;

  /**
   * @param input 任务目录、slug 合法性与协议选项。
   */
  public constructor(input: LongHorizonStateStoreInput) {
    this.directory = input.directory;
    this.valid = input.valid;
    this.slug = input.slug;
    this.options = input.options;
  }

  /**
   * 任务目录内路径（越界/未初始化返回 undefined）。
   * @param directory 任务目录。
   * @param valid slug 是否合法。
   * @param name 文件名。
   * @returns 绝对路径或 undefined。
   */
  public static taskPath(directory: string, valid: boolean, name: string): string | undefined {
    if (!valid) return undefined;
    const path = resolve(directory, name);
    const prefix = `${directory}${sep}`;
    return path.startsWith(prefix) ? path : undefined;
  }

  /**
   * `progress.md` 当前字节数（缺失为 0；只 stat 不读全文）。
   * @returns 字节数。
   */
  public progressBytes(): number {
    const path = LongHorizonStateStore.taskPath(this.directory, this.valid, PROGRESS_FILE);
    if (path === undefined || !existsSync(path)) return 0;
    try {
      return statSync(path).size;
    } catch {
      return 0;
    }
  }

  /**
   * 读 features.json（BOM/坏 JSON/形状不符都收敛为 `corrupt:true`，不抛）。
   * @returns 原始读取结果。
   */
  public readFeaturesFile(): FeaturesRead {
    const path = LongHorizonStateStore.taskPath(this.directory, this.valid, FEATURES_FILE);
    if (path === undefined || !existsSync(path)) {
      return { exists: false, corrupt: false, data: undefined };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/u, ''));
    } catch {
      return { exists: true, corrupt: true, data: undefined };
    }
    const data = LongHorizonStateStore.parseFeaturesFile(parsed, this.slug);
    return data === undefined
      ? { exists: true, corrupt: true, data: undefined }
      : { exists: true, corrupt: false, data };
  }

  /**
   * 校验 features.json 形状（任何一项不合法即整体判损坏，避免半读状态）。
   * @param raw 解析后的 JSON。
   * @param slug 任务 slug。
   * @returns 规范化数据；形状不符为 undefined。
   */
  public static parseFeaturesFile(raw: unknown, slug: string): FeaturesFile | undefined {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
    const record = raw as Record<string, unknown>;
    const list = record['features'];
    if (!Array.isArray(list)) return undefined;
    const features: LongHorizonFeature[] = [];
    for (const item of list) {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) return undefined;
      const entry = item as Record<string, unknown>;
      const id = entry['id'];
      const description = entry['description'];
      if (typeof id !== 'string' || id === '') return undefined;
      if (typeof description !== 'string') return undefined;
      features.push({ id, description, passes: entry['passes'] === true });
    }
    const verifyCommand = record['verifyCommand'];
    return {
      schemaVersion:
        typeof record['schemaVersion'] === 'number' ? record['schemaVersion'] : SCHEMA_VERSION,
      slug,
      title: typeof record['title'] === 'string' ? record['title'] : '',
      verifyCommand:
        typeof verifyCommand === 'string' && verifyCommand !== '' ? verifyCommand : undefined,
      createdAt:
        typeof record['createdAt'] === 'string' ? record['createdAt'] : new Date().toISOString(),
      features,
    };
  }

  /**
   * 新建 features.json 用的默认数据。
   * @returns 默认落盘数据。
   */
  public defaultFeatures(): FeaturesFile {
    const promptSeeds = this.options.seedFeatures ?? [
      KernelTexts.get('longHorizonProtocol.promptSeeds.text.1'),
    ];
    const seeds =
      promptSeeds.length > 0
        ? promptSeeds.slice(0, MAX_SEED_FEATURES)
        : [KernelTexts.get('longHorizonProtocol.seeds.text.1')];
    const now = this.options.now?.() ?? Date.now();
    return {
      schemaVersion: SCHEMA_VERSION,
      slug: this.slug,
      title: this.options.title ?? '',
      verifyCommand:
        this.options.verifyCommand !== undefined && this.options.verifyCommand !== ''
          ? this.options.verifyCommand
          : undefined,
      createdAt: new Date(now).toISOString(),
      features: seeds.map((description, index) => ({
        id: `F${String(index + 1)}`,
        description,
        passes: false,
      })),
    };
  }

  /**
   * 原子写 features.json（共享 `AtomicFileWriter.writeSync`：唯一临时名 + 有界重试）。
   * @param data 要写入的数据。
   * @throws Error 路径不可用/写入失败时抛出。
   */
  public writeFeatures(data: FeaturesFile): void {
    const path = LongHorizonStateStore.taskPath(this.directory, this.valid, FEATURES_FILE);
    if (path === undefined) {
      throw new Error(KernelTexts.get('longHorizonProtocol.writeFeatures.error.1'));
    }
    AtomicFileWriter.writeSync(path, `${JSON.stringify(data, null, 2)}\n`);
  }

  /**
   * 备份损坏的 features.json（保留最近 5 份证据，再重建）。
   */
  public backupCorrupt(): void {
    const path = LongHorizonStateStore.taskPath(this.directory, this.valid, FEATURES_FILE);
    if (path === undefined || !existsSync(path)) return;
    try {
      const stamp = new Date(this.options.now?.() ?? Date.now())
        .toISOString()
        .replace(/[:.]/gu, '-');
      renameSync(path, `${path}.corrupt-${stamp}`);
      // 损坏备份此前无上限累积；只保留最近 5 份（保留证据、不无限占盘）。
      const dir = dirname(path);
      const prefix = `${basename(path)}.corrupt-`;
      const backups = readdirSync(dir)
        .filter((name) => name.startsWith(prefix))
        .sort();
      for (const stale of backups.slice(0, Math.max(0, backups.length - 5))) {
        try {
          unlinkSync(join(dir, stale));
        } catch {
          /* 清理失败不阻断修复 */
        }
      }
    } catch {
      /* 备份失败不阻断修复：ensure 仍会写新文件 */
    }
  }

  /**
   * 确保某个状态文件存在（缺失时写入默认内容）。
   * @param name 文件名。
   * @param initial 初始内容。
   */
  public ensureFile(name: string, initial: string): void {
    const path = LongHorizonStateStore.taskPath(this.directory, this.valid, name);
    if (path === undefined || existsSync(path)) return;
    writeFileSync(path, initial, 'utf8');
  }

  /**
   * progress.md 超过上限时保留后半段（从之后的第一个 `## ` 起），避免无限增长。
   *
   * 按 UTF-8 字节安全地从尾部取预算；裁剪走原子替换，失败不把「追加已成功」改判为失败。
   * @param path progress.md 绝对路径。
   */
  public trimProgressIfNeeded(path: string): void {
    if (!existsSync(path)) return;
    let size: number;
    try {
      size = statSync(path).size;
    } catch {
      return;
    }
    if (size <= MAX_PROGRESS_BYTES) return;
    let text: string;
    try {
      text = readFileSync(path, 'utf8');
    } catch {
      return;
    }
    const header = KernelTexts.get('longHorizonProtocol.header.text.1', {
      arg0: String(this.slug),
    });
    const cut = text.indexOf('\n## ', Math.floor(text.length / 2));
    const tail = cut < 0 ? text.slice(-Math.floor(text.length / 2)) : text.slice(cut + 1);
    const budget = Math.max(0, MAX_PROGRESS_BYTES - Buffer.byteLength(header, 'utf8'));
    const kept = LongHorizonStateStore.utf8TailWithinBytes(tail, budget);
    try {
      AtomicFileWriter.writeSync(path, `${header}${kept}`);
    } catch {
      /* 裁剪是维护动作：写失败不应把「追加已成功」改判为失败 */
    }
  }

  /**
   * 从字符串尾部截取不超过 `maxBytes` 的 UTF-8 **完整码点**片段（不产生替换字符）。
   * @param text 原文。
   * @param maxBytes 结果允许的最大 UTF-8 字节数。
   * @returns 尾部片段（原文字节数不超限时原样返回）。
   */
  public static utf8TailWithinBytes(text: string, maxBytes: number): string {
    const bytes = Buffer.from(text, 'utf8');
    if (bytes.length <= maxBytes) return text;
    let start = Math.max(0, bytes.length - Math.max(0, Math.floor(maxBytes)));
    while (start < bytes.length && ((bytes[start] ?? 0) & 0xc0) === 0x80) {
      start += 1;
    }
    return bytes.subarray(start).toString('utf8');
  }
}
