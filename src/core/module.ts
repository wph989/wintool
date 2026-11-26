import type { ConfigStore } from './config';
import type { Logger } from './logger';

/** 托盘菜单项。key 用于点击分发;handler 是点击回调,不会发给托盘进程 */
export interface WMenuItem {
  title: string;
  tooltip: string;
  checked?: boolean;
  enabled?: boolean;
  hidden?: boolean;
  items?: WMenuItem[];
  key?: string;
}

export interface TrayApi {
  /** 用模块自己的菜单项替换托盘中本模块的子菜单内容 */
  setMenu(items: ModuleMenuItem[]): void;
  /** 更新托盘图标悬浮提示 */
  setTooltip(text: string): void;
}

/**
 * 工具箱模块接口。
 * 新功能 = 实现 ToolModule + 在 registry 注册,即可获得配置/托盘/通知/日志能力。
 */
export interface ToolModule {
  /** 全局唯一 id,同时是配置命名空间 config.modules.<id> */
  id: string;
  /** 托盘子菜单标题 */
  label: string;
  init(ctx: ModuleContext): Promise<void> | void;
  /** 平台和窗口准备完毕后启动后台任务，避免初始化失败时已经执行业务动作。 */
  start?(): Promise<void> | void;
  dispose?(): Promise<void> | void;
}

export interface ModuleContext {
  config: ConfigStore;
  notify(title: string, body: string): void;
  logger: Logger;
  tray: TrayApi;
  /** 退出整个工具箱(托盘菜单"退出"/模块主动退出) */
  quit(): void;
}

/** 模块菜单项:key 用于点击分发,handler 是点击回调(不会发给托盘进程) */
export type ModuleMenuItem = Omit<WMenuItem, 'items'> & { items?: ModuleMenuItem[]; handler?: () => void };

export function makeItem(
  title: string,
  opts: Partial<Omit<ModuleMenuItem, 'title'>> = {},
): ModuleMenuItem {
  return {
    title,
    tooltip: opts.tooltip ?? title,
    checked: opts.checked,
    enabled: opts.enabled ?? true,
    hidden: opts.hidden ?? false,
    items: opts.items,
    key: opts.key,
    handler: opts.handler,
  };
}
