import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { createInterface, type Interface } from 'readline';
import { setTimeout as delay } from 'timers/promises';
import { Logger } from './logger';
import { terminateProcessTree } from './process';

const log = new Logger('notify');
const MAX_PENDING = 20;
const IDLE_MS = 60_000;
const ACK_TIMEOUT_MS = 15_000;

/**
 * 常驻通知宿主通过 stdin 接收 JSON，避免每条通知都启动一次 PowerShell。
 * 通知内容不做脚本拼接，标题/正文只作为数据传入，XML 由 CreateTextNode 转义。
 */
const HOST_SCRIPT = `
$ErrorActionPreference = 'Stop'
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
$appId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $ok = $false
  $errorText = ''
  try {
    $message = $line | ConvertFrom-Json
    $xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
    $texts = $xml.GetElementsByTagName('text')
    $texts.Item(0).AppendChild($xml.CreateTextNode([string]$message.title)) | Out-Null
    $texts.Item(1).AppendChild($xml.CreateTextNode([string]$message.body)) | Out-Null
    [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show($xml)
    $ok = $true
  } catch { $errorText = $_.Exception.Message }
  [Console]::Out.WriteLine($(if ($ok) { 'ok' } else { 'error: ' + $errorText }))
  [Console]::Out.Flush()
}
`.trim();

export class Notifier {
  private pending: Array<{ title: string; body: string }> = [];
  private draining: Promise<void> | null = null;
  private controller = new AbortController();
  private lastFireAt = -Infinity;
  private host: ChildProcessWithoutNullStreams | null = null;
  private hostLines: Interface | null = null;
  private hostStderr = '';
  private ack: { resolve(): void; reject(error: Error): void } | null = null;
  private ackHost: ChildProcessWithoutNullStreams | null = null;
  private ackTimer: NodeJS.Timeout | null = null;
  private idleTimer: NodeJS.Timeout | null = null;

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
      if (this.pending.length && !this.controller.signal.aborted) { this.startDrain(); return; }
      this.scheduleIdle();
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
      try { await this.sendToast(title, body); }
      catch (error) { if (!signal.aborted) log.warn('Toast 通知未成功显示', error); }
    }
  }

  private spawnHost(): ChildProcessWithoutNullStreams {
    const encoded = Buffer.from(HOST_SCRIPT, 'utf16le').toString('base64');
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.host = child; this.hostStderr = '';
    const lines = createInterface({ input: child.stdout }); this.hostLines = lines;
    lines.on('line', line => this.receiveAck(child, line));
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (data: string) => { this.hostStderr = (this.hostStderr + data).slice(-2000); });
    child.stdin.on('error', error => this.failHost(child, error));
    child.on('error', error => this.failHost(child, error));
    child.on('exit', code => {
      if (this.host === child) this.failHost(child, new Error(`通知宿主已退出 (${code})`));
    });
    return child;
  }

  private receiveAck(child: ChildProcessWithoutNullStreams, line: string): void {
    if (this.ackHost !== child || !this.ack) return;
    const ack = this.ack;
    this.ack = null; this.ackHost = null;
    if (this.ackTimer) clearTimeout(this.ackTimer);
    this.ackTimer = null;
    if (line === 'ok') ack.resolve();
    else ack.reject(new Error(`${line || '通知宿主返回失败'}${this.hostStderr ? '：' + this.hostStderr.trim() : ''}`));
  }

  private failHost(child: ChildProcessWithoutNullStreams, error: Error): void {
    if (this.host === child) { this.host = null; this.hostLines?.close(); this.hostLines = null; }
    if (this.ackHost !== child) return;
    const ack = this.ack;
    this.ack = null; this.ackHost = null;
    if (this.ackTimer) clearTimeout(this.ackTimer);
    this.ackTimer = null;
    ack?.reject(error);
  }

  private sendToast(title: string, body: string): Promise<void> {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    const child = this.host ?? this.spawnHost();
    return new Promise((resolve, reject) => {
      this.ack = { resolve, reject }; this.ackHost = child;
      this.ackTimer = setTimeout(() => this.failHost(child, new Error('通知宿主响应超时')), ACK_TIMEOUT_MS);
      try { child.stdin.write(JSON.stringify({ title, body }) + '\n', 'utf8'); }
      catch (error) { this.failHost(child, error instanceof Error ? error : new Error(String(error))); }
    });
  }

  private scheduleIdle(): void {
    if (!this.host || this.idleTimer) return;
    // 通知是低频事件；闲置后释放 PowerShell，突发通知仍可复用同一个宿主。
    this.idleTimer = setTimeout(() => { this.idleTimer = null; void this.stopHost(); }, IDLE_MS);
    this.idleTimer.unref?.();
  }

  private async stopHost(): Promise<void> {
    const child = this.host;
    this.host = null;
    this.hostLines?.close();
    this.hostLines = null;
    if (child) await terminateProcessTree(child, log);
  }

  async dispose(): Promise<void> {
    this.pending.length = 0;
    this.controller.abort();
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    const ack = this.ack;
    this.ack = null; this.ackHost = null;
    if (this.ackTimer) clearTimeout(this.ackTimer);
    this.ackTimer = null;
    ack?.reject(new Error('通知服务已退出'));
    await this.draining;
    await this.stopHost();
  }
}
