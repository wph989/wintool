import * as path from 'node:path';
import { Worker } from 'node:worker_threads';
import type { RuntimePaths, RuntimeSnapshot } from './runtime-database';
import type { RunRecord, RunSummary } from './types';

export interface RuntimeStore {
  initialize(now: number): Promise<RuntimeSnapshot>;
  claim(run: RunRecord, occurrence?: { planId: string; at: number }): Promise<{ accepted: boolean; runs: RunSummary[] }>;
  save(run: RunRecord): Promise<RunSummary[]>;
  summaries(): Promise<RunSummary[]>;
  detail(id: string): Promise<RunRecord | undefined>;
  close(): Promise<void>;
}

/** 单一 Worker 串行执行存储请求，磁盘阻塞不占用调度和窗口线程。 */
export class RuntimeRepository implements RuntimeStore {
  private worker: Worker;
  private sequence = 0;
  private pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void; timer: NodeJS.Timeout }>();
  private failure?: Error;
  private closed = false;
  constructor(files: RuntimePaths, outputBudget?: number) {
    this.worker = new Worker(path.join(__dirname, 'runtime-worker.js'), { workerData: { files, outputBudget } });
    this.worker.on('message', (message: { id: number; data?: unknown; error?: string }) => {
      const request = this.pending.get(message.id); if (!request) return;
      this.pending.delete(message.id); clearTimeout(request.timer);
      if (message.error) request.reject(new Error(message.error)); else request.resolve(message.data);
    });
    const fail = (error: Error): void => {
      this.failure = error;
      for (const request of this.pending.values()) { clearTimeout(request.timer); request.reject(error); }
      this.pending.clear();
    };
    this.worker.on('error', fail);
    this.worker.on('exit', code => { if (!this.closed || this.pending.size) fail(new Error(`运行存储进程已退出 (${code})`)); });
  }
  private invoke<T>(method: string, args: unknown[], timeoutMs: number): Promise<T> {
    if (this.failure || this.closed) return Promise.reject(this.failure ?? new Error('运行存储已关闭'));
    return new Promise((resolve, reject) => {
      const id = ++this.sequence;
      const timer = setTimeout(() => {
        // 单次读写长期不返回说明 Worker 或磁盘已卡死；终止本进程内的任务，
        // 由调度层显示存储错误并停止继续执行，而不是让界面和退出无限等待。
        const request = this.pending.get(id);
        if (!request) return;
        this.pending.delete(id);
        const error = new Error(`运行存储操作超时：${method}`);
        request.reject(error);
        if (method !== 'close') {
          this.failure = error;
          for (const other of this.pending.values()) { clearTimeout(other.timer); other.reject(error); }
          this.pending.clear();
        }
      }, timeoutMs);
      this.pending.set(id, { resolve: value => resolve(value as T), reject, timer });
      try { this.worker.postMessage({ id, method, args }); }
      catch (error) {
        this.pending.delete(id); clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }
  private call<T>(method: string, ...args: unknown[]): Promise<T> { return this.invoke<T>(method, args, 30_000); }
  initialize(now: number): Promise<RuntimeSnapshot> { return this.call('initialize', now); }
  claim(run: RunRecord, occurrence?: { planId: string; at: number }): Promise<{ accepted: boolean; runs: RunSummary[] }> { return this.call('claim', run, occurrence); }
  save(run: RunRecord): Promise<RunSummary[]> { return this.call('save', run); }
  summaries(): Promise<RunSummary[]> { return this.call('summaries'); }
  detail(id: string): Promise<RunRecord | undefined> { return this.call('detail', id); }
  async close(): Promise<void> {
    if (this.closed) return;
    try { if (!this.failure) await this.invoke('close', [], 5000); }
    catch { /* 退出时存储无法响应也必须继续终止 Worker */ }
    finally { this.closed = true; await this.worker.terminate(); }
  }
}
