import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { PublicSurface } from '../../scripts/publicSurface.ts';
import { ApiSurfaceGate } from '../../scripts/apiSurface.ts';

const snapshot = (source: string, entry = "export { Client, request } from './service.ts';") => {
  const root = mkdtempSync(join(tmpdir(), 'api-signatures-'));
  try {
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({
      compilerOptions: { strict: true, types: [], lib: ['es2022'], allowImportingTsExtensions: true },
      include: ['src/**/*.ts'],
    }));
    writeFileSync(join(root, 'src', 'index.ts'), entry);
    writeFileSync(join(root, 'src', 'input.ts'), 'export interface Options { readonly key: string }');
    writeFileSync(join(root, 'src', 'service.ts'), source);
    return new PublicSurface(root).signatures();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

const service = `
  interface Input { readonly id?: string }
  export class Client<T extends string = string> {
    private counter = 1;
    constructor(public readonly name: string) {}
    run(value: T, options?: Input): T { this.counter++; return value; }
    static version() { return 1; }
  }
  export function request(input: number): string;
  export function request(input: string): number;
  export function request(input: string | number): string | number { return input; }
  export type Internal = { status: number };
`;

test('签名忽略注释、格式、实现、私有字段和未公开的声明', () => {
  const before = snapshot(service);
  const after = snapshot(service.replace('counter', 'total').replace('this.counter++;', '/* changed */')
    .replace('status: number', 'status: boolean').replace('id?: string', 'id ? : string')
    .replace('return 1;', 'return 2;'));
  assert.deepEqual(after, before);
  assert.deepEqual(Object.keys(before.exports), ['Client', 'request']);
  assert.equal(before.declarations['request']?.length, 2);
  assert.equal(before.declarations['Internal'], undefined);
});

test('符号名不变时，检测构造器、泛型、可选参数、推断返回值、重载和引用类型变化', () => {
  const before = snapshot(service);
  const after = snapshot(service.replace('name: string', 'name: number')
    .replace('extends string = string', 'extends number = number')
    .replace('options?: Input', 'options: Input').replace('return 1;', "return 'v2';")
    .replace('request(input: number): string', 'request(input: boolean): string')
    .replace('readonly id?: string', 'id: number'));
  const diff = ApiSurfaceGate.signatureProblems(after, before).join('\n');
  for (const expected of ['name: number', 'extends number', 'options: Input', 'version(): string',
    'input: boolean', 'id: number', 'id?: string']) {
    assert.ok(diff.includes(expected), expected);
  }
});

test('类型导出与值导出分别比较，递归引用只收录一次', () => {
  const source = 'export class Item { next?: Item; }';
  const before = snapshot(source, "export { Item as Result } from './service.ts';");
  const after = snapshot(source, "export type { Item as Result } from './service.ts';");
  assert.deepEqual(Object.keys(after.declarations), ['Item']);
  assert.match(ApiSurfaceGate.signatureProblems(after, before).join('\n'), /Result/u);
});

test('跟踪内联导入、推断结果及其间接引用的类型', () => {
  const actual = snapshot(`
    class Result { options?: import('./input.ts').Options; }
    export const create = () => new Result();
  `, "export { create } from './service.ts';");
  assert.ok(actual.declarations['Result']);
  assert.ok(actual.declarations['Options']?.some((line) => line.includes('readonly key: string')));
});

test('同名重载顺序发生变化时给出差异，缺失或错误快照不能通过，也不会自动改写', () => {
  const exports = { read: 'value read' };
  const lines = ['declare function read(x: string): string;', 'declare function read(x: number): number;'];
  const current = { exports, declarations: { read: lines } };
  const surface = { symbols: () => ['read'], wildcards: () => [], signatures: () => current };
  let golden = '';
  let writes = 0;
  const gate = new ApiSurfaceGate(
    (path) => path.endsWith('api-wildcards.json') ? '[]' : golden,
    (_path, text) => { writes++; golden = text; },
  );
  for (const invalid of ['', '{}', '{"symbols":["read"]}', '{"src/index.ts":{"exports":{},"declarations":{}}}']) {
    golden = invalid;
    assert.equal(gate.run(['--check'], surface), 1);
  }
  assert.equal(writes, 0);
  assert.equal(gate.run(['--update-golden'], surface), 0);
  assert.equal(gate.run(['--check'], surface), 0);
  const changed = { exports, declarations: { read: [...lines].reverse() } };
  assert.equal(gate.run(['--check'], { ...surface, signatures: () => changed }), 1);
  assert.equal(writes, 1);
});
