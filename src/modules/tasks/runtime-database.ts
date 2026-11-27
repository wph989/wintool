import { DatabaseSync } from 'node:sqlite';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isActive, type RunRecord, type RunSummary } from './types';
import { finishRun, validateRun } from './run-state';

export interface RuntimePaths { database: string; history: string; cursors: string }
export interface RuntimeSnapshot { cursors: Record<string, number>; runs: RunSummary[]; warnings: string[] }
const ACTIVE_SQL = "'waiting','queued','running','retrying'";

/** 生产环境只在 Worker 创建连接，事务边界不暴露给调用者拼装。 */
export class RuntimeDatabase {
  private db: DatabaseSync;
  private warnings: string[] = [];
  private summaryCache: RunSummary[] | null = null;
  private writesSinceTrim = 0;
  constructor(private files: RuntimePaths, private outputBudget = 64 * 1024 * 1024) {
    this.db = new DatabaseSync(files.database, { timeout: 1000 });
    try {
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;');
    const version = this.db.prepare('PRAGMA user_version').get() as { user_version: number };
    if (version.user_version > 1) throw new Error('运行数据库版本高于当前程序，请使用匹配版本。');
    const check = this.db.prepare('PRAGMA quick_check').get();
    if (Object.values(check ?? {})[0] !== 'ok') throw new Error('运行数据库损坏，已停止启动任务。');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS cursors(plan_id TEXT PRIMARY KEY, at INTEGER NOT NULL CHECK(at>=0));
      CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, plan_id TEXT, created_at INTEGER NOT NULL,
        status TEXT NOT NULL, version INTEGER NOT NULL, record TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS attempts(run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        step_index INTEGER NOT NULL, attempt_index INTEGER NOT NULL, ended_at INTEGER,
        metadata TEXT NOT NULL, output TEXT, output_bytes INTEGER NOT NULL DEFAULT 0, pruned INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(run_id,step_index,attempt_index));
      CREATE INDEX IF NOT EXISTS runs_created ON runs(created_at DESC);
      PRAGMA user_version=1;
    `);
    } catch (error) { this.db.close(); throw error; }
  }

  private transaction<T>(body: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = body(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  initialize(now: number): RuntimeSnapshot {
    // 直接操作数据库的修复路径可能绕过写入方法；启动时缓存从磁盘重新建立。
    this.summaryCache = null; this.writesSinceTrim = 0;
    this.migrate(now);
    this.transaction(() => {
      for (const row of this.db.prepare('SELECT plan_id,at FROM cursors').all()) {
        if (typeof row.plan_id !== 'string' || !row.plan_id || !Number.isSafeInteger(row.at) || Number(row.at) < 0) throw new Error('计划游标结构损坏，已停止启动任务。');
      }
      const damaged = [];
      for (const row of this.db.prepare('SELECT * FROM runs').all()) {
        try {
          const run = this.detail(String(row.id));
          if (!run || run.id !== row.id || run.status !== row.status || run.createdAt !== row.created_at || !Number.isSafeInteger(row.version) || Number(row.version) < 1) throw new Error('运行索引与记录不一致');
        } catch (error) {
          damaged.push({ record: row, attempts: this.db.prepare('SELECT * FROM attempts WHERE run_id=?').all(row.id!), error: String(error) });
        }
      }
      if (damaged.length) {
        // 先保存原始行再隔离坏历史，不能因为一条损坏记录丢掉其余运行和游标。
        const backup = this.files.database + `.quarantine-${randomUUID()}.json`;
        fs.writeFileSync(backup, JSON.stringify(damaged, null, 2), { encoding: 'utf8', flag: 'wx' });
        for (const row of damaged) this.db.prepare('DELETE FROM runs WHERE id=?').run(row.record.id!);
        this.warnings.push(`已隔离 ${damaged.length} 条损坏历史，原始数据保存在 ${backup}`);
      }
      const active = this.db.prepare(`SELECT id FROM runs WHERE status IN (${ACTIVE_SQL})`).all() as { id: string }[];
      for (const { id } of active) {
        const run = this.detail(id)!;
        finishRun(run, 'interrupted', now, '工具箱退出或重启导致中断，未自动续跑'); this.writeRun(run);
      }
      this.trim();
    });
    return { cursors: Object.fromEntries((this.db.prepare('SELECT plan_id,at FROM cursors').all() as { plan_id: string; at: number }[]).map(row => [row.plan_id, row.at])),
      runs: this.summaries(), warnings: this.warnings };
  }

  private migrate(now: number): void {
    if (this.db.prepare("SELECT value FROM meta WHERE key='legacy-imported'").get()) return;
    const backups: Record<string, string> = {};
    const read = (file: string): string | undefined => {
      try {
        const text = fs.readFileSync(file, 'utf8');
        const backup = file + '.before-sqlite.bak';
        // 首次迁移备份保持不变，失败重试也不能覆盖可供恢复的原始内容。
        if (!fs.existsSync(backup)) fs.writeFileSync(backup, text, { encoding: 'utf8', flag: 'wx' });
        backups[path.basename(file)] = backup;
        return text.replace(/^\uFEFF/, '');
      } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
    };
    const cursorText = read(this.files.cursors);
    const cursors: Record<string, number> = Object.create(null);
    if (cursorText !== undefined) {
      const parsed: unknown = JSON.parse(cursorText);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('旧计划游标损坏，已停止启动任务，请修复原文件。');
      for (const [id, value] of Object.entries(parsed)) {
        const at = value && typeof value === 'object' ? (value as { at?: unknown }).at : undefined;
        if (!id || !Number.isSafeInteger(at) || Number(at) < 0) throw new Error('旧计划游标损坏，已停止启动任务，请修复原文件。');
        cursors[id] = Number(at);
      }
    }
    const historyText = read(this.files.history);
    const records: RunRecord[] = [];
    if (historyText !== undefined) {
      let values: unknown[] = [];
      try { const parsed: unknown = JSON.parse(historyText); if (!Array.isArray(parsed)) throw new Error('历史须为数组'); values = parsed; }
      catch { this.warnings.push('旧运行历史无法解析，原文件已备份，已保留计划游标。'); }
      for (const value of values) {
        try { validateRun(value); records.push(value); }
        catch { this.warnings.push('已隔离一条损坏的旧运行历史，原始内容保存在迁移备份中。'); }
      }
    }
    this.transaction(() => {
      const insert = this.db.prepare('INSERT INTO cursors(plan_id,at) VALUES(?,?)');
      for (const [id, at] of Object.entries(cursors)) insert.run(id, at);
      for (const record of records) {
        if (isActive(record.status)) finishRun(record, 'interrupted', now, '工具箱重启导致中断，未自动续跑');
        this.writeRun(record);
      }
      this.db.prepare("INSERT INTO meta(key,value) VALUES('legacy-imported',?)").run(JSON.stringify({ at: now, backups }));
      this.trim();
    });
  }

  claim(run: RunRecord, occurrence?: { planId: string; at: number }): { accepted: boolean; runs: RunSummary[] } {
    validateRun(run);
    if (occurrence && (!occurrence.planId || occurrence.planId !== run.planId || !Number.isSafeInteger(occurrence.at) || occurrence.at < 0)) throw new Error('计划触发游标无效');
    return this.transaction(() => {
      if (occurrence) {
        const current = this.db.prepare('SELECT at FROM cursors WHERE plan_id=?').get(occurrence.planId) as { at: number } | undefined;
        if (current && current.at >= occurrence.at) return { accepted: false, runs: this.summaries() };
        this.db.prepare('INSERT INTO cursors(plan_id,at) VALUES(?,?) ON CONFLICT(plan_id) DO UPDATE SET at=excluded.at').run(occurrence.planId, occurrence.at);
      }
      this.writeRun(run); this.writeCompleted(run);
      return { accepted: true, runs: this.summaries() };
    });
  }

  save(run: RunRecord): RunSummary[] {
    validateRun(run);
    return this.transaction(() => { this.writeRun(run); this.writeCompleted(run); return this.summaries(); });
  }

  /** 活动运行每次状态变化都要落盘；裁剪和历史计数只需在终态或少量写入后执行。 */
  private writeCompleted(run: RunRecord): void {
    if (isActive(run.status)) {
      if (++this.writesSinceTrim < 25) return;
    }
    this.writesSinceTrim = 0;
    this.trim();
  }

  private writeRun(run: RunRecord): void {
    const snapshot = structuredClone(run);
    const upsert = this.db.prepare(`INSERT INTO attempts(run_id,step_index,attempt_index,ended_at,metadata,output,output_bytes)
      VALUES(?,?,?,?,?,?,?) ON CONFLICT(run_id,step_index,attempt_index) DO UPDATE SET ended_at=excluded.ended_at,
      metadata=excluded.metadata,output=CASE WHEN attempts.pruned=1 THEN NULL ELSE excluded.output END,
      output_bytes=CASE WHEN attempts.pruned=1 THEN 0 ELSE excluded.output_bytes END`);
    for (const step of snapshot.steps) step.attempts = [];
    delete snapshot.version;
    this.db.prepare(`INSERT INTO runs(id,plan_id,created_at,status,version,record) VALUES(?,?,?,?,1,?)
      ON CONFLICT(id) DO UPDATE SET status=excluded.status,record=excluded.record,version=runs.version+1`)
      .run(run.id, run.planId ?? null, run.createdAt, run.status, JSON.stringify(snapshot));
    run.steps.forEach((step, si) => step.attempts.forEach((attempt, ai) => {
      const { outputTail, outputPruned: _pruned, ...metadata } = attempt;
      upsert.run(run.id, si, ai, attempt.endedAt ?? null, JSON.stringify(metadata), outputTail ?? null, Buffer.byteLength(outputTail ?? '', 'utf8'));
    }));
    if (!this.summaryCache) return;
    const row = this.db.prepare('SELECT version FROM runs WHERE id=?').get(run.id) as { version: number };
    const { steps: _steps, ...record } = snapshot;
    const summary = { ...record, version: row.version } as RunSummary;
    const index = this.summaryCache.findIndex(item => item.id === run.id);
    if (index >= 0) { this.summaryCache[index] = summary; return; }
    const head = this.summaryCache[0];
    // 正常运行按创建时间递增；异常顺序直接失效，由下次查询按数据库顺序重建。
    if (head && run.createdAt < head.createdAt) { this.summaryCache = null; return; }
    this.summaryCache.unshift(summary);
  }

  private trim(): void {
    const active = (this.db.prepare(`SELECT count(*) AS n FROM runs WHERE status IN (${ACTIVE_SQL})`).get() as { n: number }).n;
    const deleted = this.db.prepare(`DELETE FROM runs WHERE status NOT IN (${ACTIVE_SQL}) AND id NOT IN
      (SELECT id FROM runs WHERE status NOT IN (${ACTIVE_SQL}) ORDER BY created_at DESC,rowid DESC LIMIT ?)`)
      .run(Math.max(0, 100 - active)).changes;
    if (Number(deleted) > 0) this.summaryCache = null;
    let bytes = (this.db.prepare('SELECT coalesce(sum(output_bytes),0) AS n FROM attempts').get() as { n: number }).n;
    if (bytes <= this.outputBudget) return;
    const rows = this.db.prepare('SELECT run_id,step_index,attempt_index,output_bytes FROM attempts WHERE output_bytes>0 ORDER BY ended_at,rowid').all() as
      { run_id: string; step_index: number; attempt_index: number; output_bytes: number }[];
    const clear = this.db.prepare('UPDATE attempts SET output=NULL,output_bytes=0,pruned=1 WHERE run_id=? AND step_index=? AND attempt_index=?');
    const changed = new Set<string>();
    for (const row of rows) {
      if (bytes <= this.outputBudget) break;
      clear.run(row.run_id, row.step_index, row.attempt_index); bytes -= row.output_bytes; changed.add(row.run_id);
    }
    for (const id of changed) this.db.prepare('UPDATE runs SET version=version+1 WHERE id=?').run(id);
    if (changed.size) this.summaryCache = null;
  }

  summaries(): RunSummary[] {
    if (this.summaryCache) return this.summaryCache;
    this.summaryCache = (this.db.prepare('SELECT record,version FROM runs ORDER BY created_at DESC,rowid DESC').all() as { record: string; version: number }[]).map(row => {
      const { steps: _steps, ...record } = JSON.parse(row.record) as RunRecord;
      return { ...record, version: row.version };
    });
    return this.summaryCache;
  }

  detail(id: string): RunRecord | undefined {
    const row = this.db.prepare('SELECT record,version FROM runs WHERE id=?').get(id) as { record: string; version: number } | undefined;
    if (!row) return undefined;
    const run = JSON.parse(row.record) as RunRecord; run.version = row.version;
    for (const item of this.db.prepare('SELECT * FROM attempts WHERE run_id=? ORDER BY step_index,attempt_index').all(id) as
      { step_index: number; attempt_index: number; metadata: string; output: string | null; output_bytes: number; pruned: number }[]) {
      if (!run.steps[item.step_index] || item.attempt_index !== run.steps[item.step_index].attempts.length || item.output_bytes !== Buffer.byteLength(item.output ?? '', 'utf8')) throw new Error('运行步骤或尝试数据损坏，已停止读取');
      run.steps[item.step_index].attempts.push({ ...JSON.parse(item.metadata), ...(item.output === null ? {} : { outputTail: item.output }), ...(item.pruned ? { outputPruned: true } : {}) });
    }
    validateRun(run); return run;
  }

  close(): void { this.db.close(); }
}
