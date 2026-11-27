import { randomUUID } from 'node:crypto';
import type { ConfigStore } from '../../core/config';
import type { Logger } from '../../core/logger';
import type { execCommand } from '../../core/command';
import { type Clock, systemClock } from './clock';
import type { RuntimeStore } from './repository';
import { ScheduleObserver } from './scheduler';
import { FlowRunner } from './runner';
import { presentTasks, presentRun, labels } from './presentation';
import { createDefaultTasksConfig, isActive, type ExecutionMode, type TasksConfig, type Plan, type RunRecord, type RunSummary, type Step } from './types';
import { isExpired } from './time';
import { validateTasks } from './validation';
import { finishRun } from './run-state';
import { editTasks, type EntityEdit } from './editor';

export interface EngineOptions {
  config: ConfigStore;
  store: RuntimeStore;
  execute: typeof execCommand;
  dataDir: string;
  logger: Logger;
  notify(title: string, message: string): void;
  clock?: Clock;
}
interface ActiveRun { record: RunRecord; controller: AbortController; done: Promise<void> }

/** 协调触发登记与执行；数据库、时钟和进程副作用均通过明确边界注入。 */
export class TaskEngine {
  private cfg = createDefaultTasksConfig();
  private runs: RunSummary[] = [];
  private cursors: Record<string, number> = Object.create(null);
  private active = new Map<string, ActiveRun>();
  private pending = new Set<string>();
  private admission = Promise.resolve();
  private listeners = new Set<() => void>();
  private unsubscribe?: () => void;
  private timer?: NodeJS.Timeout;
  private initializing?: Promise<void>;
  private ready = false;
  private disposed = false;
  private storageError = '';
  private lifecycle = new AbortController();
  private abortRun?: Promise<string>;
  private retryDelayMs = 1000;
  private lastMinute = -1;
  private clock: Clock;
  private scheduler = new ScheduleObserver();
  private runner: FlowRunner;

  constructor(private options: EngineOptions) {
    this.clock = options.clock ?? systemClock;
    this.runner = new FlowRunner({ ...options, clock: this.clock, maxConcurrent: () => this.cfg.maxConcurrent ?? 2, changed: () => this.emit() });
  }
  initialize(): Promise<void> {
    if (this.disposed) return Promise.reject(new Error('任务服务已退出'));
    return this.initializing ??= this.open();
  }
  private async open(): Promise<void> {
    this.readConfig();
    this.unsubscribe = this.options.config.onChange(() => { this.readConfig(); this.runner.pump(); this.emit(); });
    try {
      const data = await this.options.store.initialize(this.clock.wall());
      this.cursors = Object.assign(Object.create(null), data.cursors); this.runs = data.runs; this.ready = true; this.retryDelayMs = 1000;
      for (const warning of data.warnings) { this.options.logger.warn(warning); this.options.notify('运行数据恢复', warning); }
    } catch (error) { this.storageFailure(error); }
    this.emit();
  }
  private readConfig(): void {
    const next = this.options.config.get<TasksConfig>('tasks') ?? createDefaultTasksConfig();
    validateTasks(next); this.scheduler.apply(this.cfg, next); this.cfg = next;
  }
  start(): void {
    if (this.timer || this.disposed) return;
    this.tick(); this.timer = setInterval(() => this.tick(), 500);
  }
  tick(): void {
    if (!this.ready || this.disposed) return;
    const now = this.clock.wall();
    for (const due of this.scheduler.observe(this.cfg, this.cursors, this.pending, now, this.clock.monotonic())) {
      const key = `${due.plan.id}:${due.at}`; this.pending.add(key);
      const record = this.snapshot(this.cfg, due.plan, due.at, due.plan.testMode !== false);
      if (due.skip) finishRun(record, 'skipped', now, '错过计划时间，按配置跳过');
      void this.enqueue(record, { planId: due.plan.id, at: due.at }).catch(error => {
        if (!this.disposed) this.options.logger.error('启动计划失败', error);
      }).finally(() => this.pending.delete(key));
    }
    // 触发和运行进度由提交/执行边界自行通知；空闲时最多每分钟刷新一次，避免托盘菜单每秒重建。
    const minute = Math.floor(now / 60_000);
    if (minute !== this.lastMinute) { this.lastMinute = minute; this.emit(); }
  }
  private storageFailure(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    if (message !== this.storageError) { this.options.logger.error('运行数据不可用', error); this.options.notify('任务暂未启动', message); }
    this.storageError = message; this.emit();
  }
  private emit(): void { for (const listener of this.listeners) { try { listener(); } catch (error) { this.options.logger.warn('展示状态更新失败', error); } } }
  onChange(listener: () => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }

  private snapshot(config: TasksConfig, plan: Plan, plannedAt: number, testMode: boolean, planId: string | undefined = plan.id): RunRecord {
    const flow = config.flows.find(item => item.id === plan.targetId);
    const steps: Step[] = plan.targetType === 'flow' ? flow!.steps : [{ ...plan.step, commandId: plan.targetId }];
    return { id: randomUUID(), planId, name: plan.name, targetKey: `${plan.targetType}:${plan.targetId}`, plannedAt,
      createdAt: this.clock.wall(), testMode, status: 'waiting', startTime: plan.targetType === 'flow' ? flow!.startTime : plan.startTime,
      steps: steps.map(settings => ({ command: structuredClone(config.commands.find(command => command.id === settings.commandId)!), settings: structuredClone(settings), status: 'waiting', attempts: [] })) };
  }
  private enqueue(record: RunRecord, occurrence?: { planId: string; at: number }): Promise<RunRecord> {
    const result = this.admission.then(async () => {
      if (this.disposed) throw new Error('任务服务已退出');
      if (isActive(record.status)) {
        if ([...this.active.values()].some(run => run.record.targetKey === record.targetKey)) finishRun(record, 'skipped', this.clock.wall(), '同一目标仍在执行、等待或排队，本次跳过');
        else if (this.active.size >= 100) finishRun(record, 'skipped', this.clock.wall(), '等待和执行中的运行已达到 100 次，本次跳过');
      }
      for (;;) {
        try {
          const saved = await this.options.store.claim(record, occurrence);
          this.runs = saved.runs; this.storageError = ''; this.retryDelayMs = 1000;
          if (occurrence) this.cursors[occurrence.planId] = Math.max(this.cursors[occurrence.planId] ?? -1, occurrence.at);
          if (saved.accepted && isActive(record.status) && !this.disposed) this.launch(record);
          this.emit(); return record;
        } catch (error) {
          this.storageFailure(error);
          if (!occurrence || this.disposed) throw error;
          // 保留原触发快照重试提交，不能因写盘失败把已观察到的到期任务永久丢弃。
          await this.retrySleep(this.lifecycle.signal);
        }
      }
    });
    this.admission = result.then(() => {}, () => {}); return result;
  }
  private launch(record: RunRecord): void {
    const controller = new AbortController();
    const active: ActiveRun = { record, controller, done: Promise.resolve() }; this.active.set(record.id, active);
    active.done = this.runner.run(record, controller.signal, () => this.persist(record, controller.signal), () => this.disposed)
      .catch(error => { this.options.logger.error('保存运行结束状态失败', error); })
      .finally(() => { this.active.delete(record.id); this.options.notify(record.name, labels[record.status]); this.emit(); });
  }
  private async persist(record: RunRecord, signal: AbortSignal): Promise<void> {
    // 用户取消不能丢弃终态提交；退出仍可打断重试，由下次启动统一恢复为中断。
    const persistenceSignal = isActive(record.status) ? signal : this.lifecycle.signal;
    for (;;) {
      try { this.runs = await this.options.store.save(record); this.storageError = ''; this.retryDelayMs = 1000; this.emit(); return; }
      catch (error) {
        this.storageFailure(error); if (this.disposed || persistenceSignal.aborted) throw error;
        await this.retrySleep(persistenceSignal);
      }
    }
  }
  /** 存储持续失败时指数退避，避免每秒刷日志和唤醒 Worker；恢复后立即回到正常节奏。 */
  private retrySleep(signal: AbortSignal): Promise<void> {
    const delay = this.retryDelayMs;
    this.retryDelayMs = Math.min(5000, this.retryDelayMs * 2);
    return this.clock.sleep(delay, signal);
  }
  private ensureReady(): void {
    if (!this.ready || this.disposed || this.storageError) throw new Error(this.storageError || '任务服务尚未就绪');
  }
  private async manual(record: RunRecord): Promise<string> {
    // 手动运行同样走触发登记与并发名额；跳过原因直接返回给界面。
    const result = await this.enqueue(record);
    return result.status === 'skipped' ? result.message! : '已启动：' + (result.testMode ? '演练' : '实际执行');
  }
  private describe(record: RunRecord): string {
    return `${record.name}\n模式：${record.testMode ? '演练' : '实际执行'}\n` + record.steps.map((step, index) =>
      `${index + 1}. ${step.command.name}${record.testMode && step.command.skipOnTest ? '（演练跳过）' : ''}\n${step.command.script}`).join('\n\n');
  }
  /** 用当前草稿生成一次快照，不写配置；调用前的编辑值在提交时固定。 */
  private draftSnapshot(edit: EntityEdit, mode: ExecutionMode): RunRecord {
    if (edit.kind !== 'plan') throw new Error('只能执行任务草稿');
    // 当场运行与计划时间无关；临时按停用校验，让已过期的一次性任务也能手动执行。
    const config = editTasks(this.cfg, { ...edit, values: { ...edit.values, enabled: false } }, this.clock.wall());
    const plan = config.plans.find(item => item.id === edit.id);
    if (!plan) throw new Error('任务草稿缺少执行目标');
    return this.snapshot(config, plan, this.clock.wall(), mode === 'drill');
  }
  /** 命令库和流程可直接运行，不创建计划；运行记录不归属任何计划。 */
  private directSnapshot(targetType: 'command' | 'flow', targetId: string, mode: ExecutionMode): RunRecord {
    const target = targetType === 'flow' ? this.cfg.flows.find(item => item.id === targetId) : this.cfg.commands.find(item => item.id === targetId);
    if (!target) throw new Error('命令或流程不存在，请先保存');
    const plan: Plan = { id: '', name: target.name, targetType, targetId, type: 'daily', time: '00:00:00', enabled: true, step: {} };
    return this.snapshot(this.cfg, plan, this.clock.wall(), mode === 'drill', undefined);
  }
  async runNow(planId: string, test = false): Promise<string> {
    this.ensureReady();
    const plan = this.cfg.plans.find(item => item.id === planId);
    if (!plan) throw new Error('请先保存并选择计划');
    if (isExpired(plan, this.clock.wall())) throw new Error('当天一次任务已过期，请新建任务重新安排。');
    // 在第一次 await 前固定配置，排队和持久化期间的编辑不能改变本次运行。
    return this.manual(this.snapshot(this.cfg, plan, this.clock.wall(), test || plan.testMode !== false));
  }
  preview(planId: string): string {
    const plan = this.cfg.plans.find(item => item.id === planId);
    if (!plan) throw new Error('计划不存在');
    if (isExpired(plan, this.clock.wall())) throw new Error('当天一次任务已过期，请新建任务重新安排。');
    return this.describe(this.snapshot(this.cfg, plan, this.clock.wall(), plan.testMode !== false));
  }
  previewDraft(edit: EntityEdit, mode: ExecutionMode): string { return this.describe(this.draftSnapshot(edit, mode)); }
  async runDraft(edit: EntityEdit, mode: ExecutionMode): Promise<string> {
    this.ensureReady();
    // 不检查计划的启用状态和日期：这是一次用户当场确认的独立运行。
    return this.manual(this.draftSnapshot(edit, mode));
  }
  previewDirect(targetType: 'command' | 'flow', targetId: string, mode: ExecutionMode): string { return this.describe(this.directSnapshot(targetType, targetId, mode)); }
  async runDirect(targetType: 'command' | 'flow', targetId: string, mode: ExecutionMode): Promise<string> {
    this.ensureReady();
    return this.manual(this.directSnapshot(targetType, targetId, mode));
  }
  cancel(id: string): void { const active = this.active.get(id); if (!active) throw new Error('该运行已经结束'); active.controller.abort(); }
  saveConfig(value: unknown, revision: number): void { validateTasks(value); this.options.config.saveModule('tasks', value, revision); }
  togglePause(): boolean {
    this.options.config.updateModule<TasksConfig>('tasks', latest => ({ ...(latest ?? createDefaultTasksConfig()), paused: !latest?.paused }));
    return !!this.cfg.paused;
  }
  getState() { return presentTasks(this.cfg, this.runs, this.active.size, this.runner.runningCommands, this.storageError, this.clock.wall()); }
  async detail(id: string) { const run = await this.options.store.detail(id); if (!run) throw new Error('运行记录不存在或已清理'); return presentRun(run); }
  abortShutdown(): Promise<string> {
    if (this.disposed) return Promise.reject(new Error('任务服务已退出'));
    return this.abortRun ??= this.options.execute('shutdown /a', 30, this.options.logger, this.lifecycle.signal)
      .then(result => { if (result.code !== 0 && result.code !== 1116) throw new Error(result.outputTail || result.error || '取消系统关机失败');
        return result.code === 0 ? '已取消系统关机／重启' : '当前没有系统关机倒计时'; })
      .finally(() => { this.abortRun = undefined; });
  }
  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true; if (this.timer) clearInterval(this.timer); this.timer = undefined;
    this.unsubscribe?.(); this.lifecycle.abort();
    for (const run of this.active.values()) run.controller.abort();
    // 存储或命令宿主卡死时也要让应用退出；剩余会话由下次启动统一恢复为中断。
    let deadline: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.allSettled([this.admission, this.abortRun, ...[...this.active.values()].map(run => run.done)]),
      new Promise<void>(resolve => { deadline = setTimeout(resolve, 10_000); }),
    ]);
    if (deadline) clearTimeout(deadline);
    this.listeners.clear(); await this.options.store.close();
  }
}
