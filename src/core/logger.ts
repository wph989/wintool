import * as fs from 'fs';
import * as path from 'path';
import { paths } from './paths';

type Level = 'INFO' | 'WARN' | 'ERROR' | 'DEBUG';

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
