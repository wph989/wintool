import SysTray from 'systray2';
import { iconBase64 } from './icon';
import { paths } from './paths';
import { terminateProcessTree } from './process';
import { Logger } from './logger';
import type { ModuleMenuItem, ToolModule, TrayApi, WMenuItem } from './module';

const log = new Logger('tray');

interface TrayOptions {
  appTitle: string;
  modules: ToolModule[];
  onShowWindow(): void;
  onQuit(): void;
}

/**
 * 托盘封装:
 * - 每个模块一个顶层子菜单,模块通过 forModule() 拿到自己的 TrayApi 更新菜单/提示
 * - 菜单变更采用整体重建(update-menu),点击按稳定 key 分发,避免维护 seq_id
 */
export class Tray {
  private systray: SysTray | null = null;
  private moduleMenus = new Map<string, ModuleMenuItem[]>();
  private handlers = new Map<string, () => void>();
  private tooltipText = '';
  private stopping = false;
  private refreshScheduled = false;
  private lastMenu = '';

  constructor(private opts: TrayOptions) {}

  async start(): Promise<void> {
    const systray = new SysTray({
      menu: {
        icon: iconBase64,
        title: this.opts.appTitle,
        tooltip: this.tooltipText || this.opts.appTitle,
        items: this.wireItems(),
      },
      debug: false,
      // 使用库的资源释放入口，避免改变全局 CWD 或覆盖仍在运行的辅助 exe。
      copyDir: (process as { pkg?: unknown }).pkg ? paths.trayBinDir : false,
    });
    this.systray = systray;
    // 辅助进程为异步启动,_process 在 ready 前为 null,事件注册必须等 ready
    let deadline: NodeJS.Timeout | undefined;
    try {
      await Promise.race([systray.ready(), new Promise<never>((_, reject) => {
        deadline = setTimeout(() => reject(new Error('托盘启动超时')), 20_000);
      })]);
    } finally { clearTimeout(deadline); }
    await systray.onClick((ev) => this.dispatch(ev.item as WMenuItem));
    systray.onError((err) => log.error('托盘进程错误', err));
    systray.onExit(() => {
      this.systray = null;
      if (this.stopping) {
        log.info('托盘进程已退出');
      } else {
        log.error('托盘进程意外退出,准备结束程序');
        this.opts.onQuit();
      }
    });
    log.info('托盘已就绪');
    this.refresh();
  }

  /** 给模块发放它自己的菜单/提示操作接口 */
  forModule(moduleId: string): TrayApi {
    return {
      setMenu: (items) => this.setModuleMenu(moduleId, items),
      setTooltip: (text) => this.setTooltip(text),
    };
  }

  private setModuleMenu(moduleId: string, items: ModuleMenuItem[]): void {
    this.moduleMenus.set(moduleId, items);
    this.rebuildHandlers();
    this.refresh();
  }

  private rebuildHandlers(): void {
    this.handlers.clear();
    const walk = (items: ModuleMenuItem[]): void => {
      for (const it of items) {
        const h = it.handler;
        if (it.key && typeof h === 'function') this.handlers.set(it.key, h);
        if (it.items) walk(it.items);
      }
    };
    for (const items of this.moduleMenus.values()) walk(items);
  }

  /** 组装发往托盘进程的菜单(剔除 handler 函数) */
  private wireItems(): WMenuItem[] {
    const clean = (items: ModuleMenuItem[]): WMenuItem[] =>
      items.map(({ handler: _h, ...rest }) => ({
        ...rest,
        items: rest.items ? clean(rest.items) : undefined,
      }));

    const top: WMenuItem[] = [
      { title: '打开工具箱', tooltip: '显示 WinTool 主窗口', enabled: true, key: '__open' },
      { title: '<SEPARATOR>', tooltip: '', enabled: true },
    ];
    for (const m of this.opts.modules) {
      const sub = this.moduleMenus.get(m.id) ?? [];
      top.push({ title: m.label, tooltip: m.label, enabled: true, items: clean(sub) });
    }
    top.push({ title: '<SEPARATOR>', tooltip: '', enabled: true });
    top.push({ title: '退出', tooltip: '退出 WinTool', enabled: true, key: '__quit' });
    return top;
  }

  setTooltip(text: string): void {
    this.tooltipText = text;
    this.refresh();
  }

  private refresh(): void {
    if (!this.systray || this.stopping || this.refreshScheduled) return;
    this.refreshScheduled = true;
    // 菜单与提示常在同一轮一起更新，合并成一次消息，避免辅助进程重复重建菜单。
    queueMicrotask(() => {
      this.refreshScheduled = false;
      if (!this.systray || this.stopping) return;
      const menu = {
        icon: iconBase64,
        title: this.opts.appTitle,
        tooltip: this.tooltipText || this.opts.appTitle,
        items: this.wireItems(),
      };
      const serialized = JSON.stringify(menu);
      if (serialized === this.lastMenu) return;
      this.lastMenu = serialized;
      void this.systray.sendAction({ type: 'update-menu', menu }).catch(err => {
        this.lastMenu = '';
        log.error('托盘菜单刷新失败', err);
      });
    });
  }

  private dispatch(item: WMenuItem): void {
    const key = item.key;
    if (!key) return;
    if (key === '__open') {
      this.opts.onShowWindow();
      return;
    }
    if (key === '__quit') {
      this.opts.onQuit();
      return;
    }
    const handler = this.handlers.get(key);
    if (handler) handler();
    else log.warn(`菜单点击无处理函数: ${key} (${item.title})`);
  }

  async stop(): Promise<void> {
    if (!this.systray) return;
    this.stopping = true;
    const s = this.systray;
    this.systray = null;
    let deadline: NodeJS.Timeout | undefined;
    try {
      await Promise.race([s.kill(false), new Promise<void>(resolve => {
        deadline = setTimeout(() => {
          // 辅助进程不响应退出消息时仍要完成退出，不能一直等待库的 Promise。
          if (s.process) void terminateProcessTree(s.process, log).then(resolve);
          else resolve();
        }, 3000);
      })]);
    } catch (err) {
      log.warn('托盘关闭异常', err);
      if (s.process) await terminateProcessTree(s.process, log);
    } finally { clearTimeout(deadline); }
  }
}
