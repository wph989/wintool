import * as fs from 'fs';
import * as path from 'path';
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { createInterface } from 'readline';
import { paths } from './paths';
import { iconBase64 } from './icon';
import { Logger } from './logger';
import { terminateProcessTree } from './process';
import { parseWindowAction, successResponse, type WindowAction, type WindowResult, type WindowResponse } from './protocol';
export type { WindowAction } from './protocol';

const log = new Logger('window');

interface WindowOptions {
  getState(): unknown;
  onAction(message: WindowAction): WindowResult | Promise<WindowResult>;
  onQuit(): void;
}

/** 原生 WPF 只负责显示和收集输入,调度及配置仍由现有模块管理。 */
export class DesktopWindow {
  private child: ChildProcessWithoutNullStreams | null = null;
  private stateTimer: NodeJS.Timeout | null = null;
  private stopping = false;
  private lastState = '';
  private lastConfiguration = '';
  private pendingSync = false;
  private starting: Promise<void> | null = null;
  private showWhenReady = false;

  constructor(private options: WindowOptions) {}

  start(): Promise<void> {
    if (this.stopping) return Promise.reject(new Error('工具箱窗口已停止'));
    return this.starting ??= this.spawn().finally(() => { this.starting = null; });
  }

  private prepareFiles(): void {
    // Windows PowerShell 5.1 需要 BOM 才能可靠识别含中文的 UTF-8 脚本。
    for (const name of ['ui', 'ui-state', 'ui-view', 'ui-editors', 'ui-transport', 'ui-events']) {
      const source = path.join(__dirname, '..', '..', 'assets', `${name}.ps1`);
      const content = '﻿' + fs.readFileSync(source, 'utf8').replace(/^﻿/, '');
      this.writeIfChanged(path.join(paths.dataDir, `${name}.ps1`), content);
    }
    this.writeIfChanged(paths.windowLayoutPath, fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'workspace.xaml')));
    this.writeIfChanged(paths.windowIconPath, Buffer.from(iconBase64, 'base64'));
  }

  private writeIfChanged(file: string, content: string | Buffer): void {
    const next = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
    try { if (fs.readFileSync(file).equals(next)) return; } catch { /* 首次启动或文件不可读时直接写入 */ }
    fs.writeFileSync(file, next);
  }

  private async spawn(): Promise<void> {
    this.prepareFiles();
    const child = spawn('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Sta', '-ExecutionPolicy', 'Bypass', '-File', paths.windowScriptPath,
    ], {
      windowsHide: true,
      stdio: 'pipe',
      env: { ...process.env, WINTOOL_ICON: paths.windowIconPath,
        WINTOOL_LAYOUT: paths.windowLayoutPath,
        WINTOOL_LAUNCH: (process as { pkg?: unknown }).pkg
          ? `"${process.execPath}"`
          : `"${process.execPath}" "${path.join(__dirname, '..', 'index.js')}"`,
      },
    });
    this.child = child;
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (data: string) => log.error(`窗口进程: ${data.trim()}`));
    child.stdin.on('error', (err) => {
      if (!this.stopping) log.error('窗口通信失败', err);
    });
    const lines = createInterface({ input: child.stdout });

    await new Promise<void>((resolve, reject) => {
      let ready = false;
      let settled = false;
      const finish = (error?: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        if (error) reject(error); else resolve();
      };
      const deadline = setTimeout(() => finish(new Error('工具箱窗口启动超时')), 20_000);
      child.on('error', (err) => {
        if (!ready) finish(err);
        else if (!this.stopping) log.error('窗口进程错误', err);
      });
      child.on('exit', (code) => {
        lines.close();
        if (this.stateTimer) clearInterval(this.stateTimer);
        this.stateTimer = null;
        if (this.child === child) this.child = null;
        if (!ready) { finish(new Error(`工具箱窗口已退出(exit=${code})`)); return; }
        // 辅助窗口崩溃不能连带结束调度；用户仍可从托盘重新打开，或继续让任务在后台运行。
        if (this.stopping) log.info('工具箱窗口已关闭');
        else log.error(`工具箱窗口意外退出(exit=${code})，定时任务继续运行；可从托盘重新打开`);
      });
      lines.on('line', (line) => {
        try {
          const message = JSON.parse(line) as { type: string; appId?: string };
          if (message.type === 'ready') {
            if (ready) return;
            ready = true;
            clearTimeout(deadline);
            this.publishState(true);
            log.info('工具箱主窗口已显示');
            if (message.appId) log.info(`任务栏应用标识: ${message.appId}`);
            if (this.showWhenReady) { this.showWhenReady = false; this.send({ type: 'show' }); }
            finish();
          } else if (message.type === 'action') {
            const request = parseWindowAction(message);
            // 配置提交自己串行；慢详情或运行登记不能挡住取消和退出请求。
            void (async () => {
              if (this.stopping) return;
              try {
                const result = await this.options.onAction(request);
                this.send(successResponse(request, result));
              } catch (err) {
                log.warn(`界面操作失败: ${request.action}`, err);
                const response: WindowResponse = { type: 'result', requestId: request.requestId, action: request.action, success: false,
                  message: err instanceof Error ? err.message : String(err) };
                this.send(response);
              }
              // 保存相同内容时，界面仍需在操作结果之后重新同步草稿状态。
              this.publishState(true);
            })().catch(err => log.error('窗口操作处理异常', err));
          }
        } catch (err) {
          log.warn('窗口消息无法解析', err);
        }
      });
    });
    if (this.child === child && !this.stopping) {
      // 运行进度由任务引擎主动推送；低频兜底只负责刷新「今天/明天」等与时钟相关的文案。
      this.stateTimer = setInterval(() => this.publishState(), 30_000);
    }
  }

  show(): void {
    if (this.stopping) return;
    if (this.child) { this.send({ type: 'show' }); return; }
    // 窗口意外退出后按需重建；启动期间的重复请求等 ready 后统一显示。
    this.showWhenReady = true;
    if (!this.starting) void this.start().catch(err => log.error('重新打开工具箱窗口失败', err));
  }

  beginStop(): void {
    // 退出流程一开始就禁止重建，避免清理期间托盘点击又拉起一个窗口。
    this.stopping = true;
    this.showWhenReady = false;
    if (this.stateTimer) clearInterval(this.stateTimer);
    this.stateTimer = null;
  }

  async stop(): Promise<void> {
    this.beginStop();
    const child = this.child;
    this.child = null;
    if (child) await terminateProcessTree(child, log);
  }

  publishState(force = false): void {
    // 操作后的同步即使遇到背压也不能丢弃，否则保存相同内容时草稿无法恢复。
    this.pendingSync ||= force;
    if (!this.child || this.stopping || this.child.stdin.writableNeedDrain) return;
    try {
      const state = this.options.getState() as { configuration?: unknown; tasks?: { config?: unknown } };
      const fullState = JSON.stringify(state);
      if (!this.pendingSync && fullState === this.lastState) return;
      const configuration = JSON.stringify(state.configuration);
      // 运行摘要频繁变化时只发布运行状态，配置内容仅随版本或错误变化发布。
      const wireState = { ...state };
      if (configuration === this.lastConfiguration) {
        delete wireState.configuration;
        if (wireState.tasks) { wireState.tasks = { ...wireState.tasks }; delete wireState.tasks.config; }
      }
      const line = JSON.stringify({ type: 'state', state: wireState }) + '\n';
      if (this.write(line)) {
        this.lastState = fullState;
        this.lastConfiguration = configuration;
        this.pendingSync = false;
      }
    } catch (err) { log.warn('窗口状态发布失败', err); }
  }

  private send(message: unknown): void {
    this.write(JSON.stringify(message) + '\n');
  }

  private write(line: string): boolean {
    if (this.child && !this.child.stdin.destroyed) {
      this.child.stdin.write(line, 'utf8');
      return true;
    }
    return false;
  }
}
