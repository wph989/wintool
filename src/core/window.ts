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

  constructor(private options: WindowOptions) {}

  async start(): Promise<void> {
    // Windows PowerShell 5.1 需要 BOM 才能可靠识别含中文的 UTF-8 脚本。
    for (const name of ['ui', 'ui-state', 'ui-view', 'ui-editors', 'ui-transport', 'ui-events']) {
      const source = path.join(__dirname, '..', '..', 'assets', `${name}.ps1`);
      fs.writeFileSync(path.join(paths.dataDir, `${name}.ps1`), '\uFEFF' + fs.readFileSync(source, 'utf8').replace(/^\uFEFF/, ''), 'utf8');
    }
    fs.copyFileSync(path.join(__dirname, '..', '..', 'assets', 'workspace.xaml'), paths.windowLayoutPath);
    fs.writeFileSync(paths.windowIconPath, Buffer.from(iconBase64, 'base64'));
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
      const deadline = setTimeout(() => reject(new Error('工具箱窗口启动超时')), 20_000);
      child.on('error', (err) => { clearTimeout(deadline); reject(err); });
      child.on('exit', (code) => {
        clearTimeout(deadline);
        lines.close();
        if (this.stateTimer) clearInterval(this.stateTimer);
        this.stateTimer = null;
        this.child = null;
        reject(new Error(`工具箱窗口已退出(exit=${code})`));
        if (!this.stopping && ready) this.options.onQuit();
      });
      lines.on('line', (line) => {
        try {
          const message = JSON.parse(line) as { type: string; appId?: string };
          if (message.type === 'ready') {
            ready = true;
            clearTimeout(deadline);
            this.publishState(true);
            log.info('工具箱主窗口已显示');
            if (message.appId) log.info(`任务栏应用标识: ${message.appId}`);
            resolve();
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
    if (this.child === child && !this.stopping) this.stateTimer = setInterval(() => this.publishState(), 1000);
  }

  show(): void {
    this.send({ type: 'show' });
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.stateTimer) clearInterval(this.stateTimer);
    this.stateTimer = null;
    const child = this.child;
    this.child = null;
    if (child) await terminateProcessTree(child, log);
  }

  private publishState(force = false): void {
    // 操作后的同步即使遇到背压也不能丢弃，否则保存相同内容时草稿无法恢复。
    this.pendingSync ||= force;
    if (!this.child || this.stopping || this.child.stdin.writableNeedDrain) return;
    try {
      const state = structuredClone(this.options.getState()) as { configuration?: unknown; tasks?: { config?: unknown } };
      const fullState = JSON.stringify(state);
      if (!this.pendingSync && fullState === this.lastState) return;
      const configuration = JSON.stringify(state.configuration);
      // 运行摘要频繁变化时只发布运行状态，配置内容仅随版本或错误变化发布。
      if (configuration === this.lastConfiguration) {
        delete state.configuration;
        if (state.tasks) delete state.tasks.config;
      }
      const line = JSON.stringify({ type: 'state', state }) + '\n';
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
