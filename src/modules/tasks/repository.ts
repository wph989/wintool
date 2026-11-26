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
  private pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  private failure?: Error;
  private closed = false;
  constructor(files: RuntimePaths, outputBudget?: number) {
    this.worker = new Worker(path.join(__dirname, 'runtime-worker.js'), { workerData: { files, outputBudget } });
    this.worker.on('message', (message: { id: number; data?: unknown; error?: string }) => {
      const request = this.pending.get(message.id); if (!request) return;
      this.pending.delete(message.id);
      if (message.error) request.reject(new Error(message.error)); else request.resolve(message.data);
    });
    const fail = (error: Error): void => {
      this.failure = error;
      for (const request of this.pending.values()) request.reject(error);
      this.pending.clear();
    };
    this.worker.on('error', fail);
    this.worker.on('exit', code => { if (!this.closed || this.pending.size) fail(new Error(`运行存储进程已退出 (${code})`)); });
  }
  private call<T>(method: string, ...args: unknown[]): Promise<T> {
    if (this.failure || this.closed) return Promise.reject(this.failure ?? new Error('运行存储已关闭'));
    return new Promise((resolve, reject) => {
      const id = ++this.sequence;
      this.pending.set(id, { resolve: value => resolve(value as T), reject });
      this.worker.postMessage({ id, method, args });
    });
  }
  initialize(now: number): Promise<RuntimeSnapshot> { return this.call('initialize', now); }
  claim(run: RunRecord, occurrence?: { planId: string; at: number }): Promise<{ accepted: boolean; runs: RunSummary[] }> { return this.call('claim', run, occurrence); }
  save(run: RunRecord): Promise<RunSummary[]> { return this.call('save', run); }
  summaries(): Promise<RunSummary[]> { return this.call('summaries'); }
  detail(id: string): Promise<RunRecord | undefined> { return this.call('detail', id); }
  async close(): Promise<void> {
    if (this.closed) return;
    try { if (!this.failure) await this.call('close'); }
    finally { this.closed = true; await this.worker.terminate(); }
  }
}
