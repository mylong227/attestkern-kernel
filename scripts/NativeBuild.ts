import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export class NativeBuild {
  public static run(): void {
    const root = resolve(import.meta.dirname, '..');
    const target = process.env['CARGO_TARGET_DIR'] ?? join(tmpdir(), 'omniharness-native-target');
    const result = spawnSync('cargo', ['build', '--locked', '--release', '--manifest-path', join(root, 'rust/Cargo.toml'), '--workspace'], {
      cwd: root, env: { ...process.env, CARGO_TARGET_DIR: target }, stdio: 'inherit', timeout: 900_000,
    });
    if (result.error !== undefined) throw result.error;
    if (result.status !== 0) throw new Error('Rust native build failed');
    NativeBuild.install(root, target);
  }
  private static install(root: string, target: string): void {
    const destination = join(root, 'native', process.platform + '-' + process.arch);
    const library = process.platform === 'win32' ? 'omni_napi.dll' : process.platform === 'darwin' ? 'libomni_napi.dylib' : 'libomni_napi.so';
    const cli = process.platform === 'win32' ? 'omni-cli.exe' : 'omni-cli';
    mkdirSync(destination, { recursive: true });
    copyFileSync(join(target, 'release', library), join(destination, 'omni_napi.node'));
    copyFileSync(join(target, 'release', cli), join(destination, cli));
    console.log('[native:build] ' + destination);
  }
}
NativeBuild.run();
