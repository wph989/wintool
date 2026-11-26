import { parentPort, workerData } from 'node:worker_threads';
import { RuntimeDatabase, type RuntimePaths } from './runtime-database';
import type { RunRecord } from './types';

let database: RuntimeDatabase | undefined;
parentPort!.on('message', (request: { id: number; method: string; args: unknown[] }) => {
  try {
    if (request.method === 'close') {
      database?.close(); parentPort!.postMessage({ id: request.id }); parentPort!.close(); return;
    }
    if (!database) database = new RuntimeDatabase(workerData.files as RuntimePaths, workerData.outputBudget as number | undefined);
    let data: unknown;
    switch (request.method) {
      case 'initialize': data = database.initialize(request.args[0] as number); break;
      case 'claim': data = database.claim(request.args[0] as RunRecord, request.args[1] as { planId: string; at: number } | undefined); break;
      case 'save': data = database.save(request.args[0] as RunRecord); break;
      case 'summaries': data = database.summaries(); break;
      case 'detail': data = database.detail(request.args[0] as string); break;
      default: throw new Error('未知的运行存储操作');
    }
    parentPort!.postMessage({ id: request.id, data });
  } catch (error) {
    parentPort!.postMessage({ id: request.id, error: error instanceof Error ? error.message : String(error) });
  }
});
