import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export class NativeWindowsCheck {
  private constructor() {}
  private static cli(root: string, source: string, timeout = 10000) {
    const program = join(root, 'probe.cjs');
    writeFileSync(program, source);
    return NativeWindowsCheck.command(root, '\"' + process.execPath + '\" \"' + program + '\"', timeout);
  }
  private static command(root: string, text: string, timeout = 10000) {
    const binary = resolve(import.meta.dirname, '..', 'native', 'win32-x64', 'attestkern-cli.exe');
    const command = join(root, 'command.txt');
    writeFileSync(command, text);
    return spawnSync(binary, ['sandbox', 'run', '--workspace', root, '--command-file', command, '--timeout-ms', String(timeout)], {
      encoding: 'utf8', timeout: timeout + 10000, maxBuffer: 2 * 1024 * 1024,
      env: { ...process.env, ATTESTKERN_NATIVE_SECRET_CANARY: 'must-not-reach-child' },
    });
  }
  public static async run(root: string): Promise<void> {
    const unicode = NativeWindowsCheck.command(root, 'echo 原生中文');
    assert.equal(unicode.status, 0, unicode.stderr);
    assert.equal(unicode.stdout.trim(), '原生中文');
    const inside = join(root, 'allowed.txt');
    const allowed = NativeWindowsCheck.cli(root, 'require("node:fs").writeFileSync(' + JSON.stringify(inside) + ', "allowed");console.log("WRITE_OK")');
    assert.equal(allowed.status, 0, allowed.stderr + allowed.stdout);
    assert.equal(readFileSync(inside, 'utf8'), 'allowed');
    const outside = join(root, '..', 'attestkern-outside-' + root.split(/[\\/]/u).at(-1) + '.txt');
    const denied = NativeWindowsCheck.cli(root, 'try {require("node:fs").writeFileSync(' + JSON.stringify(outside) + ',"bad");process.exit(9)} catch(e){if(e.code!=="EPERM"&&e.code!=="EACCES")throw e;console.log("DENIED")}');
    try { assert.equal(denied.status, 0, denied.stderr + denied.stdout);assert.match(denied.stdout, /DENIED/u);assert.equal(existsSync(outside), false); }
    finally { if (existsSync(outside)) rmSync(outside); }
    const environment = NativeWindowsCheck.cli(root, 'console.log(process.env.ATTESTKERN_NATIVE_SECRET_CANARY === undefined ? "ENV_OK" : "LEAK")');
    assert.equal(environment.status, 0, environment.stderr + environment.stdout);assert.match(environment.stdout, /ENV_OK/u);
    // 进程树隔离：超时必须杀掉**孙进程**，且孙进程经继承 stdio 的输出要被捕获。
    // 时序口径（防冷启动假红）：旧实现只给 1200ms，孙进程 Node 冷启动在负载下可能超过它，
    // 于是「打印 CHILD_READY」与「沙箱超时」竞速，偶发假红。这里把超时抬到 6000ms 覆盖
    // 冷启动，并让晚写落在 `timeout + 5000`ms——超时后必有 5 秒余量，再等 6000ms 复核，
    // 「超时后 late 不存在」是确定性判据，不依赖启动抖动。
    const timeoutMs = 6000;
    const lateDelayMs = timeoutMs + 5000;
    const started = join(root, 'descendant-started.txt');
    const late = join(root, 'descendant-late.txt');
    const child = 'require("node:fs").writeFileSync(' + JSON.stringify(started) + ',"started");'
      + 'console.log("CHILD_READY");'
      + 'setTimeout(()=>require("node:fs").writeFileSync(' + JSON.stringify(late) + ',"bad"),' + String(lateDelayMs) + ');setInterval(()=>{},1000)';
    const tree = NativeWindowsCheck.cli(root, 'require("node:child_process").spawn(process.execPath,["-e",' + JSON.stringify(child) + '],{stdio:"inherit"});setInterval(()=>{},1000)', timeoutMs);
    assert.equal(tree.status, 124, tree.stderr + tree.stdout);
    assert.equal(existsSync(started), true, 'descendant never started: ' + tree.stderr + tree.stdout);
    assert.match(tree.stdout, /CHILD_READY/u);
    await delay(6000);assert.equal(existsSync(late), false, 'descendant survived timeout');
    const flood = NativeWindowsCheck.cli(root, 'process.stdout.write("x".repeat(2*1024*1024))');
    assert.equal(flood.status, 125, flood.stderr);assert.ok(flood.stdout.length <= 1024 * 1024);
  }
}
