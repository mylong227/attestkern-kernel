/** 一个执行环境的前台命令和后台作业共享同一次 DLL 启动探测。 */
export class ShellConsolePolicy {
  private required = false;

  public get inherit(): boolean {
    return this.required;
  }

  public requireInheritance(): void {
    this.required = true;
  }
}
