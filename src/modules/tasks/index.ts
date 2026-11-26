import type { ModuleContext, ToolModule } from '../../core/module';
import { makeItem } from '../../core/module';
import { TaskEngine } from './engine';
import { Logger } from '../../core/logger';
import type { EngineOptions } from './engine';

/** 入口只负责窗口与托盘适配，执行状态与持久化集中在任务服务。 */
export class TasksModule implements ToolModule {
  id = 'tasks';
  label = '定时任务';
  private engine!: TaskEngine;
  private unsubscribe?: () => void;
  constructor(private services: Omit<EngineOptions, 'config' | 'notify'>) {}
  async init(ctx: ModuleContext): Promise<void> {
    this.engine = new TaskEngine({ ...this.services, config: ctx.config, notify: ctx.notify });
    const refresh = (): void => {
      const state = this.engine.getState();
      ctx.tray.setTooltip(`WinTool | 定时任务：${state.activeCount} 个运行，${state.plans.length} 个计划`);
      ctx.tray.setMenu([
        makeItem(`${state.activeCount} 个运行 · ${state.runningCommands} 条命令执行中`, { enabled: false }),
        makeItem(state.config.paused ? '恢复计划' : '暂停计划', { key: 'tasks:pause', handler: () => {
          try { this.engine.togglePause(); } catch (err) { ctx.notify('定时任务', String(err)); }
        } }),
        ...state.plans.map(plan => makeItem(`${plan.name} · ${plan.displayNext}`, { enabled: false })),
      ]);
    };
    await this.engine.initialize(); this.unsubscribe = this.engine.onChange(refresh); refresh();
  }
  start(): void { this.engine.start(); }
  getUiState(): ReturnType<TaskEngine['getState']> { return this.engine.getState(); }
  getRun(id: string) { return this.engine.detail(id); }
  previewDraft(edit: Parameters<TaskEngine['previewDraft']>[0], mode: Parameters<TaskEngine['previewDraft']>[1]) { return this.engine.previewDraft(edit, mode); }
  runDraft(edit: Parameters<TaskEngine['runDraft']>[0], mode: Parameters<TaskEngine['runDraft']>[1]) { return this.engine.runDraft(edit, mode); }
  previewDirect(targetType: Parameters<TaskEngine['previewDirect']>[0], targetId: string, mode: Parameters<TaskEngine['previewDirect']>[2]) { return this.engine.previewDirect(targetType, targetId, mode); }
  runDirect(targetType: Parameters<TaskEngine['runDirect']>[0], targetId: string, mode: Parameters<TaskEngine['runDirect']>[2]) { return this.engine.runDirect(targetType, targetId, mode); }
  async handleUiAction(action: string, id?: string): Promise<string> {
    switch (action) {
      case 'togglePause': return this.engine.togglePause() ? '后续计划已暂停' : '计划已恢复';
      case 'testRun': return this.engine.runNow(id!, true);
      case 'runNow': return this.engine.runNow(id!);
      case 'previewRun': return this.engine.preview(id!);
      case 'cancelRun': this.engine.cancel(id!); return '已请求停止本次运行';
      case 'abortShutdown': return this.engine.abortShutdown();
      default: new Logger('tasks').warn(`未知操作 ${action}`); throw new Error('未知的定时任务操作');
    }
  }
  async dispose(): Promise<void> { this.unsubscribe?.(); await this.engine?.dispose(); }
}
