import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { constants, copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export class NativeWindowsCheck {
  private constructor(private readonly binary: string) {}
  private cli(root: string, source: string, timeout = 10000) {
    const program = join(root, 'probe.cjs');
    writeFileSync(program, source);
    return this.command(root, '\"' + process.execPath + '\" \"' + program + '\"', timeout);
  }
  private command(root: string, text: string, timeout = 10000) {
    const command = join(root, 'command.txt');
    writeFileSync(command, text);
    return spawnSync(this.binary, ['sandbox', 'run', '--workspace', root, '--command-file', command, '--timeout-ms', String(timeout)], {
      encoding: 'utf8', timeout: timeout + 10000, maxBuffer: 2 * 1024 * 1024,
      env: { ...process.env, ATTESTKERN_NATIVE_SECRET_CANARY: 'must-not-reach-child' },
    });
  }
  public static async run(root: string): Promise<void> {
    // 临时安装目录与受限工作区并列，沙箱内的写授权不能覆盖被测程序。
    const install = mkdtempSync(join(dirname(root), 'attestkern-install-'));
    try {
      const source = resolve(import.meta.dirname, '..', 'native', 'win32-x64', 'attestkern-cli.exe');
      const binary = join(install, 'attestkern-cli.exe');
      copyFileSync(source, binary, constants.COPYFILE_EXCL);
      assert.ok(readFileSync(source).equals(readFileSync(binary)), 'installed CLI differs from package');
      const contract = new NativeWindowsCheck(binary);
      const original = contract.dacl(root);
      await contract.checkIsolation(root);
      assert.equal(contract.dacl(root), original, 'workspace DACL was not restored');
    } finally {
      await rm(install, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }
  private dacl(root: string): string {
    const shell = join(process.env['SystemRoot']!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    // Windows 首次传播继承时可设置 AI 记录位。比较实际 DACL 字节（含 ACE 顺序、继承位）和继承保护状态。
    const inspect = [
      "$ErrorActionPreference = 'Stop'",
      '$security = [System.IO.Directory]::GetAccessControl($env:ATTESTKERN_CHECK_ROOT)',
      '$acl = [System.Security.AccessControl.RawSecurityDescriptor]::new($security.GetSecurityDescriptorBinaryForm(), 0).DiscretionaryAcl',
      '$bytes = [byte[]]::new($acl.BinaryLength)',
      '$acl.GetBinaryForm($bytes, 0)',
      '$security.AreAccessRulesProtected.ToString() + ":" + [Convert]::ToBase64String($bytes)',
    ].join('\n');
    const result = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-Command', inspect], {
      env: { ...process.env, ATTESTKERN_CHECK_ROOT: root }, encoding: 'utf8', timeout: 10000, windowsHide: true,
    });
    assert.equal(result.status, 0, result.stderr);
    const acl = result.stdout.trim();
    assert.match(acl, /^(?:True|False):[A-Za-z0-9+/]+=*$/u);
    return acl;
  }
  private async checkIsolation(root: string): Promise<void> {
    const unicode = this.command(root, 'echo 原生中文');
    assert.equal(unicode.status, 0, unicode.stderr);
    assert.equal(unicode.stdout.trim(), '原生中文');
    const inside = join(root, 'allowed.txt');
    const allowed = this.cli(root, 'require("node:fs").writeFileSync(' + JSON.stringify(inside) + ', "allowed");console.log("WRITE_OK")');
    assert.equal(allowed.status, 0, allowed.stderr + allowed.stdout);
    assert.equal(readFileSync(inside, 'utf8'), 'allowed');
    const outside = join(root, '..', 'attestkern-outside-' + root.split(/[\\/]/u).at(-1) + '.txt');
    const denied = this.cli(root, 'try {require("node:fs").writeFileSync(' + JSON.stringify(outside) + ',"bad");process.exit(9)} catch(e){if(e.code!=="EPERM"&&e.code!=="EACCES")throw e;console.log("DENIED")}');
    try { assert.equal(denied.status, 0, denied.stderr + denied.stdout);assert.match(denied.stdout, /DENIED/u);assert.equal(existsSync(outside), false); }
    finally { if (existsSync(outside)) rmSync(outside); }
    const environment = this.cli(root, 'console.log(process.env.ATTESTKERN_NATIVE_SECRET_CANARY === undefined ? "ENV_OK" : "LEAK")');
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
    const tree = this.cli(root, 'require("node:child_process").spawn(process.execPath,["-e",' + JSON.stringify(child) + '],{stdio:"inherit"});setInterval(()=>{},1000)', timeoutMs);
    assert.equal(tree.status, 124, tree.stderr + tree.stdout);
    assert.equal(existsSync(started), true, 'descendant never started: ' + tree.stderr + tree.stdout);
    assert.match(tree.stdout, /CHILD_READY/u);
    await delay(6000);assert.equal(existsSync(late), false, 'descendant survived timeout');
    const flood = this.cli(root, 'process.stdout.write("x".repeat(2*1024*1024))');
    assert.equal(flood.status, 125, flood.stderr);assert.ok(flood.stdout.length <= 1024 * 1024);
  }
}
