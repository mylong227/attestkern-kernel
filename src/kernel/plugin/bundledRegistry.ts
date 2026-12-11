import type { BundledPlugin } from "./bundledRegistry/bundledPlugin.ts";
export type { BundledPlugin } from "./bundledRegistry/bundledPlugin.ts";

/**
 * @beta
 */
export const BUNDLED_PLUGINS: readonly BundledPlugin[] = [
  {
    name: 'github-tools',
    version: '0.1.0',
    description: `GitHub 仓库/Issue 检索（声明 net.connect）`,
    author: 'AttestKernel Samples',
    permissions: ['net.connect'],
    entry: 'index.js',
    source: 'bundled',
    localPath: 'examples/plugins/github-tools',
  },
  {
    name: 'web-fetch',
    version: '0.1.0',
    description: `抓取网页并抽取正文文本（声明 net.connect）`,
    author: 'AttestKernel Samples',
    permissions: ['net.connect'],
    entry: 'index.js',
    source: 'bundled',
    localPath: 'examples/plugins/web-fetch',
  },
  {
    name: 'pdf-read',
    version: '0.1.0',
    description: `读取本地 PDF 抽取文本（声明 fs.read）`,
    author: 'AttestKernel Samples',
    permissions: ['fs.read'],
    entry: 'index.js',
    source: 'bundled',
    localPath: 'examples/plugins/pdf-read',
  },
  {
    name: 'hello-tool',
    version: '0.1.0',
    description: `示例工具插件：注册 hello 工具验证插件闭环（无敏感权限）`,
    author: 'AttestKernel Samples',
    permissions: [],
    entry: 'index.js',
    source: 'bundled',
    localPath: 'examples/plugins/hello-tool',
  },
];
