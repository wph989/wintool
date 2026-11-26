import type { execCommand, ExecResult } from '../../core/command';
import type { Logger } from '../../core/logger';
import { type Clock, waitAbsolute, waitDuration } from './clock';
import { finishRun } from './run-state';
import { parseTime } from './time';
import type { RunRecord, RunStatus } from './types';
interface RunnerOptions {
  execute: typeof execCommand; clock: Clock; dataDir: string; logger: Logger;
  maxConcurrent(): number; changed(): void;
}
/** 执行名额只覆盖真实命令，时间等待和重试等待不占名额。 */
export class FlowRunner {
  runningCommands = 0;
  private queue: (() => void)[] = [];
  constructor(private options: RunnerOptions) {}
  pump(): void { while (this.queue.length && this.runningCommands < this.options.maxConcurrent()) this.queue.shift()!(); }
  private acquire(signal: AbortSignal): Promise<() => void> {
    return new Promise((resolve, reject) => {
      const abort = (): void => { this.queue = this.queue.filter(item => item !== grant); reject(new Error('取消')); };
      const grant = (): void => {
        signal.removeEventListener('abort', abort);
        if (signal.aborted) { reject(new Error('取消')); return; }
        this.runningCommands++; this.options.changed(); let released = false;
        resolve(() => { if (released) return; released = true; this.runningCommands--; this.pump(); this.options.changed(); });
      };
      if (signal.aborted) { reject(new Error('取消')); return; }
      signal.addEventListener('abort', abort, { once: true }); this.queue.push(grant); this.pump();
    });
  }
  async run(record: RunRecord, signal: AbortSignal, persist: () => Promise<void>, disposed: () => boolean): Promise<void> {
    const { clock, logger } = this.options;
    let outcome: Extract<RunStatus, 'succeeded' | 'partial' | 'failed' | 'canceled' | 'interrupted'> = 'succeeded';
    let message: string | undefined;
    const wait = async (milliseconds: number, retry = false, since = clock.monotonic()): Promise<void> => {
      signal.throwIfAborted(); if (!milliseconds) return;
      const until = since + milliseconds;
      record.status = retry ? 'retrying' : 'waiting'; record.waitUntil = clock.wall() + Math.ceil(Math.max(0, until - clock.monotonic()));
      // 落盘耗时属于从上次命令结束开始的等待，不能在慢存储后重新等待完整时长。
      await persist(); await waitDuration(clock, Math.max(0, until - clock.monotonic()), signal); delete record.waitUntil;
    };
    try {
      if (record.startTime) {
        const at = new Date(record.plannedAt); const time = parseTime(record.startTime)!; at.setHours(time.h, time.m, time.s, 0);
        const until = Math.max(record.plannedAt, at.getTime());
        if (until > clock.wall()) { record.waitUntil = until; await persist(); await waitAbsolute(clock, until, signal); delete record.waitUntil; }
      }
      let previousEnded = clock.monotonic();
      for (const step of record.steps) {
        await wait((step.settings.delaySec ?? 0) * 1000, false, previousEnded);
        if (record.testMode && step.command.skipOnTest) {
          step.status = 'simulated'; step.startedAt = step.endedAt = clock.wall(); previousEnded = clock.monotonic(); record.startedAt ??= step.startedAt; await persist(); continue;
        }
        let succeeded = false;
        for (let index = 0; index <= (step.settings.maxRetries ?? 0); index++) {
          signal.throwIfAborted(); record.status = step.status = 'queued'; await persist();
          const release = await this.acquire(signal);
          try {
            signal.throwIfAborted(); record.status = step.status = 'running'; record.startedAt ??= clock.wall(); step.startedAt ??= clock.wall();
            const attempt: RunRecord['steps'][number]['attempts'][number] = { startedAt: clock.wall() }; step.attempts.push(attempt);
            // 确认本次尝试已经落盘，才能跨越产生外部副作用的执行边界。
            await persist(); signal.throwIfAborted(); logger.info(`「${record.name}」${step.command.name}，第 ${index + 1} 次执行`);
            let result: ExecResult;
            try { result = await this.options.execute(step.command.script, step.settings.timeoutSec ?? 180, logger, signal,
              { shell: step.command.shell, cwd: step.command.cwd || this.options.dataDir }); }
            catch (error) { result = { code: null, timedOut: false, outputTail: '', error: String(error) }; }
            Object.assign(attempt, { endedAt: clock.wall(), exitCode: result.code, timedOut: result.timedOut, outputTail: result.outputTail, error: result.error });
            previousEnded = clock.monotonic();
            succeeded = !signal.aborted && !result.timedOut && !result.error && result.code !== null && (step.command.successExitCodes ?? [0]).includes(result.code);
            await persist();
          } finally { release(); }
          signal.throwIfAborted(); if (succeeded) break;
          if (index < (step.settings.maxRetries ?? 0)) { step.status = 'retrying'; await wait((step.settings.retryIntervalSec ?? 30) * 1000, true, previousEnded); }
        }
        step.endedAt = clock.wall(); step.status = succeeded ? 'succeeded' : 'failed';
        if (!succeeded) {
          if (step.settings.onFailure !== 'continue') { outcome = 'failed'; message = `步骤「${step.command.name}」最终失败，流程终止`; break; }
          outcome = 'partial';
        }
        await persist();
      }
    } catch (error) {
      outcome = signal.aborted ? disposed() ? 'interrupted' : 'canceled' : 'failed';
      message = signal.aborted ? disposed() ? '工具箱退出，运行中断' : '用户停止本次运行' : String(error);
    } finally { finishRun(record, outcome, clock.wall(), message); await persist(); }
  }
}
