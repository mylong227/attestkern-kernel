/**
 * AttestHome 判据：归属根解析的唯一事实源。
 *
 * 钉三条口径（见 src/kernel/util/attestHome.ts 注释）：
 * ① 显式注入 > ATTESTKERN_HOME 环境变量 > ~/.attestkern（注入压过环境——判据封闭性不受真机 setx 影响）；
 * ② ATTESTKERN_HOME 是「整体搬盘」的唯一旋钮：sessions/tmp 全部跟随；
 * ③ ATTESTKERN_TMP_DIR 可单独指定临时根。
 */
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { AttestHome } from '../../src/kernel/util/attestHome.ts';

test('AttestHome：无注入无环境时回落 ~/.attestkern（历史行为逐字节一致）', () => {
  assert.strictEqual(AttestHome.dir(undefined, {}), join(homedir(), '.attestkern'));
});

test('AttestHome：显式注入压过 ATTESTKERN_HOME（判据封闭性）', () => {
  const env = { ATTESTKERN_HOME: 'D:\\attestkern-home' };
  assert.strictEqual(
    AttestHome.dir('C:\\tmp\\fake-home', env),
    join('C:\\tmp\\fake-home', '.attestkern'),
  );
  // 不注入时环境变量生效（相对路径解析为绝对）。
  assert.strictEqual(AttestHome.dir(undefined, env), resolve('D:\\attestkern-home'));
  // 空白值视同未设置。
  assert.strictEqual(
    AttestHome.dir(undefined, { ATTESTKERN_HOME: '   ' }),
    join(homedir(), '.attestkern'),
  );
});

test('AttestHome：sessions/tmp 全部跟随归属根；ATTESTKERN_TMP_DIR 可单独覆盖', () => {
  // 2026-11-08：此前用 `D:\oh-home` 这类 Windows 字面路径，Linux CI 上 path.join 视为相对路径
  // ⇒ 判据只在 Windows 绿。归属根改用平台无关的绝对路径（tmpdir）。
  const home = join(tmpdir(), 'oh-home');
  const env = { ATTESTKERN_HOME: home };
  assert.strictEqual(AttestHome.sessionsDir(undefined, env), join(home, 'sessions'));
  assert.strictEqual(AttestHome.tmpRoot(undefined, env), join(home, 'tmp'));
  const tmpOverride = join(tmpdir(), 'oh-tmp');
  assert.strictEqual(AttestHome.tmpRoot(undefined, { ATTESTKERN_TMP_DIR: tmpOverride }), resolve(tmpOverride));
  // 注入 home 时同样跟随（且不受 ATTESTKERN_HOME 干扰）。
  const injected = join(tmpdir(), 'injected-home');
  assert.strictEqual(
    AttestHome.sessionsDir(injected, env),
    join(injected, '.attestkern', 'sessions'),
  );
});
