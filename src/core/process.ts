import { spawn, type ChildProcess } from 'child_process';
import type { Logger } from './logger';

/** Windows 的 child.kill() 只结束父进程；取消和超时必须清理整棵命令进程树。 */
export function terminateProcessTree(child: ChildProcess, log: Logger): Promise<void> {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const killer = spawn('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], {
      windowsHide: true, stdio: 'ignore',
    });
    let finished = false;
    const finish = (failed: boolean): void => {
      if (finished) return;
      finished = true;
      clearTimeout(deadline);
      if (failed && child.exitCode === null && child.signalCode === null) {
        log.warn(`终止进程树失败，尝试结束父进程 pid=${child.pid}`);
        try { child.kill(); } catch (err) { log.warn('结束父进程失败', err); }
      }
      resolve();
    };
    // 清理程序本身也要有上限，避免退出流程被系统工具永久拖住。
    const deadline = setTimeout(() => { killer.kill(); finish(true); }, 5000);
    killer.once('error', (err) => { log.warn('无法启动进程清理程序', err); finish(true); });
    killer.once('close', (code) => finish(code !== 0));
  });
}

/** 外部工具独立运行，但启动失败仍必须被观察，不能触发未处理的 error 事件。 */
export function launchDetached(command: string, args: string[], log: Logger): void {
  const child = spawn(command, args, { windowsHide: true, detached: true, stdio: 'ignore' });
  child.once('error', (err) => log.warn(`外部程序启动失败: ${command}`, err));
  child.unref();
}
