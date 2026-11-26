import { spawn, type ChildProcess } from 'child_process';
import { setTimeout as delay } from 'timers/promises';
import { Logger } from './logger';
import { terminateProcessTree } from './process';

const log = new Logger('notify');
const MAX_PENDING = 20;

/** CreateTextNode 已负责 XML 转义；这里只处理 PowerShell 字符串的单引号。 */
function buildScript(title: string, body: string): string {
  const quote = (value: string): string => value.replace(/'/g, "''");
  return `
$ErrorActionPreference = 'Stop'
try {
  [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
  $xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
  $texts = $xml.GetElementsByTagName('text')
  $texts.Item(0).AppendChild($xml.CreateTextNode('${quote(title)}')) | Out-Null
  $texts.Item(1).AppendChild($xml.CreateTextNode('${quote(body)}')) | Out-Null
  $appId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'
  [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show($xml)
  exit 0
} catch { exit 1 }
`.trim();
}

export class Notifier {
  private pending: Array<{ title: string; body: string }> = [];
  private draining: Promise<void> | null = null;
  private controller = new AbortController();
  private lastFireAt = -Infinity;

  notify(title: string, body: string): void {
    if (this.controller.signal.aborted) return;
    // 通知进程较慢时只保留有限的近期消息，避免无限队列占用内存。
    if (this.pending.length >= MAX_PENDING) this.pending.shift();
    this.pending.push({ title, body });
    this.startDrain();
  }

  private startDrain(): void {
    if (this.draining) return;
    this.draining = this.drain().catch((err) => {
      if (!this.controller.signal.aborted) log.warn('通知队列执行失败', err);
    }).finally(() => {
      this.draining = null;
      if (this.pending.length) this.startDrain();
    });
  }

  private async drain(): Promise<void> {
    const { signal } = this.controller;
    while (this.pending.length && !signal.aborted) {
      // 通知间隔使用单调时钟，系统时间向后调整时不会延迟数小时。
      const gap = performance.now() - this.lastFireAt;
      if (gap < 1000) await delay(1000 - gap, undefined, { signal });
      if (signal.aborted) return;
      const { title, body } = this.pending.shift()!;
      this.lastFireAt = performance.now();
      const encoded = Buffer.from(buildScript(title, body), 'utf16le').toString('base64');
      const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded],
        { windowsHide: true, stdio: 'ignore' });
      await this.waitForExit(child, title);
    }
  }

  private async waitForExit(child: ChildProcess, title: string): Promise<void> {
    const { signal } = this.controller;
    let termination: Promise<void> | undefined;
    const terminate = (): void => { termination ??= terminateProcessTree(child, log); };
    signal.addEventListener('abort', terminate, { once: true });
    // 通知失败不得无限占用一个 PowerShell 进程或阻塞后面的消息。
    const deadline = setTimeout(terminate, 15_000);
    try {
      await new Promise<void>((resolve) => {
        child.once('error', (err) => { log.warn('通知发送失败', err); resolve(); });
        child.once('close', (code) => {
          if (code !== 0 && !signal.aborted) log.warn(`Toast 通知未成功显示(exit=${code}) title="${title}"`);
          resolve();
        });
      });
    } finally {
      clearTimeout(deadline);
      signal.removeEventListener('abort', terminate);
      await termination;
    }
  }

  async dispose(): Promise<void> {
    this.pending.length = 0;
    this.controller.abort();
    await this.draining;
  }
}
