/**
 * `scripts/publicSurface.mjs` 的类型声明（tests 参与类型检查后，测试文件对它的
 * import 需要显式声明；实现保持 .mjs 以便 npm scripts 直接运行）。
 */
export declare const ROOT: string;
export declare const MAX_PUBLIC_SYMBOLS: number;
export declare function computePublicSymbols(root?: string): string[];
