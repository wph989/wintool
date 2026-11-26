import type { ToolModule, ModuleContext, TrayApi } from './module';
import { Logger } from './logger';

const log = new Logger('registry');

const modules: ToolModule[] = [];
const initialized: ToolModule[] = [];

export function registerModule(m: ToolModule): void {
  if (modules.some((x) => x.id === m.id)) {
    log.warn(`模块 id 重复,跳过注册: ${m.id}`);
    return;
  }
  modules.push(m);
}

export function listModules(): ToolModule[] {
  return [...modules];
}

export async function initAll(ctx: ModuleContext, trayFor: (id: string) => TrayApi): Promise<void> {
  for (const m of modules) {
    try {
      // 每个模块拿到的 tray 都是绑定自己 id 的独立接口
      await m.init({ ...ctx, tray: trayFor(m.id) });
      initialized.push(m);
      log.info(`模块已加载: ${m.id} (${m.label})`);
    } catch (err) {
      log.error(`模块初始化失败: ${m.id}`, err);
      try { await m.dispose?.(); } catch (cleanupError) { log.warn(`初始化失败后的模块清理失败: ${m.id}`, cleanupError); }
      throw err;
    }
  }
}

export async function disposeAll(): Promise<void> {
  // 逆序释放已初始化的模块，避免后初始化的依赖使用已释放的资源。
  for (const m of initialized.splice(0).reverse()) {
    try {
      await m.dispose?.();
    } catch (err) {
      log.error(`模块清理失败: ${m.id}`, err);
    }
  }
}

export async function startAll(): Promise<void> {
  for (const module of initialized) await module.start?.();
}
