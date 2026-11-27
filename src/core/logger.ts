import * as fs from 'fs';
import * as path from 'path';
import { paths } from './paths';

type Level = 'INFO' | 'WARN' | 'ERROR' | 'DEBUG';
const MAX_LOG_BYTES = 5 * 1024 * 1024;
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const MAINTENANCE_MS = 60 * 60 * 1000;
let lastMaintenance = 0;

/** 限制单个日志体积并按天清理旧文件；每小时最多检查一次，避免每行都做磁盘操作。 */
function maintain(file: string, now: number): void {
  if (now - lastMaintenance < MAINTENANCE_MS) return;
  lastMaintenance = now;
  try {
    if (fs.statSync(file).size >= MAX_LOG_BYTES) {
      const rotated = file + '.1';
      fs.rmSync(rotated, { force: true });
      fs.renameSync(file, rotated);
    }
  } catch { /* 首次写入时文件尚不存在 */ }
  try {
    const cutoff = now - RETENTION_MS;
    for (const name of fs.readdirSync(paths.logDir)) {
      if (!/^wintool-\d{4}-\d{2}-\d{2}\.log(?:\.1)?$/.test(name)) continue;
      const target = path.join(paths.logDir, name);
      if (fs.statSync(target).mtimeMs < cutoff) fs.rmSync(target, { force: true });
    }
  } catch { /* 清理失败不能影响日志写入 */ }
}

function dateStr(d: Date): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function timeStr(d: Date): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

export class Logger {
  constructor(private scope: string) {}

  private write(level: Level, msg: string): void {
    const now = new Date();
    const file = path.join(paths.logDir, `wintool-${dateStr(now)}.log`);
    const line = `[${timeStr(now)}] [${level}] [${this.scope}] ${msg}\n`;
    try {
      maintain(file, now.getTime());
      fs.appendFileSync(file, line, 'utf8');
    } catch {
      // 日志写失败不应影响主流程
    }
    if (process.env.WINTOOL_VERBOSE) {
      process.stdout.write(line);
    }
  }

  info(msg: string): void {
    this.write('INFO', msg);
  }
  warn(msg: string, err?: unknown): void {
    const detail = err instanceof Error ? ` :: ${err.message}` : err != null ? ` :: ${String(err)}` : '';
    this.write('WARN', msg + detail);
  }
  error(msg: string, err?: unknown): void {
    const detail = err instanceof Error ? ` :: ${err.stack || err.message}` : err != null ? ` :: ${String(err)}` : '';
    this.write('ERROR', msg + detail);
  }
  debug(msg: string): void {
    this.write('DEBUG', msg);
  }
}
