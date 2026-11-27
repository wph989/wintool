import { spawn } from 'child_process';
import { createInterface } from 'readline';
import * as iconv from 'iconv-lite';
import type { Logger } from './logger';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { randomUUID, createHash } from 'crypto';
import { paths } from './paths';

export interface ExecResult {
  code: number | null;
  timedOut: boolean;
  outputTail: string;
  error?: string;
}

const OUTPUT_LIMIT = 4000;
const OUTPUT_BYTE_LIMIT = OUTPUT_LIMIT * 4;
let systemEncoding: Promise<string> | undefined;

function getSystemEncoding(log: Logger): Promise<string> {
  // 只在出现非 UTF-8 输出时查询一次；异步查询不会阻塞界面和调度线程。
  return systemEncoding ??= new Promise(resolve => {
    const child = spawn('cmd.exe', ['/d', '/c', 'chcp'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    let output = '';
    let finished = false;
    const finish = (): void => {
      if (finished) return;
      finished = true;
      clearTimeout(deadline);
      const encoding = `cp${output.match(/\b\d+\b/)?.[0] ?? '65001'}`;
      resolve(iconv.encodingExists(encoding) ? encoding : 'utf8');
    };
    child.stdout?.on('data', (chunk: Buffer) => { output += chunk.toString('ascii').slice(0, 256 - output.length); });
    const deadline = setTimeout(() => { child.kill(); finish(); }, 3000);
    child.once('error', err => { log.warn('命令输出代码页查询失败', err); finish(); });
    child.once('close', finish);
  });
}

/** 固定大小的环形缓冲保留真正的输出尾部，长命令不会持续占用内存。 */
export class OutputBuffer {
  private data = Buffer.alloc(OUTPUT_BYTE_LIMIT);
  private position = 0;
  private length = 0;
  private prefix = Buffer.alloc(2);
  private prefixLength = 0;
  truncated = false;

  capture(chunk: Buffer): void {
    // 即使尾部缓冲已经覆盖文件头，也要保留 Windows UTF-16 输出的 BOM 信息。
    if (this.prefixLength < 2) this.prefixLength += chunk.copy(this.prefix, this.prefixLength, 0, 2 - this.prefixLength);
    this.truncated ||= this.length + chunk.length > OUTPUT_BYTE_LIMIT;
    if (chunk.length >= OUTPUT_BYTE_LIMIT) {
      chunk.copy(this.data, 0, chunk.length - OUTPUT_BYTE_LIMIT);
      this.position = 0;
      this.length = OUTPUT_BYTE_LIMIT;
      return;
    }
    const remaining = OUTPUT_BYTE_LIMIT - this.position;
    chunk.copy(this.data, this.position, 0, remaining);
    if (chunk.length > remaining) chunk.copy(this.data, 0, remaining);
    this.position = (this.position + chunk.length) % OUTPUT_BYTE_LIMIT;
    this.length = Math.min(OUTPUT_BYTE_LIMIT, this.length + chunk.length);
  }

  async read(log: Logger): Promise<string> {
    const output = this.length < OUTPUT_BYTE_LIMIT ? this.data.subarray(0, this.length)
      : Buffer.concat([this.data.subarray(this.position), this.data.subarray(0, this.position)]);
    if (this.prefix[0] === 0xff && this.prefix[1] === 0xfe) return iconv.decode(output, 'utf16le');
    let start = 0;
    // 尾部截断可能从 UTF-8 的续字节开始；完整流则不跳过任何字节。
    if (this.truncated) while (start < 3 && (output[start] & 0xc0) === 0x80) start++;
    try { return new TextDecoder('utf-8', { fatal: true }).decode(output.subarray(start)); }
    catch { return iconv.decode(output, await getSystemEncoding(log)); }
  }
}

/** Windows 参数转义只用于 PowerShell；CMD 的 /s /c 部分保留现有原始引号。 */
function quoteArgument(value: string): string {
  if (value && !/[\s"]/u.test(value)) return value;
  return '"' + value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/g, '$1$1') + '"';
}

export class CommandSupervisor {
  private lifecycle = new AbortController();
  private operations = new Set<Promise<ExecResult>>();
  private hostPath?: string;
  constructor(private dataDir: string) {}
  private prepareHost(): string {
    if (this.hostPath) return this.hostPath;
    const content = fs.readFileSync(path.join(__dirname, '..', 'native', 'command-host.exe'));
    const hash = createHash('sha256').update(content).digest('hex').slice(0, 20);
    const directory = path.join(this.dataDir, 'native'); fs.mkdirSync(directory, { recursive: true });
    const target = path.join(directory, `command-host-${hash}.exe`);
    // 版本使用不同文件名，升级不会覆盖仍被旧进程占用的二进制文件。
    if (!fs.existsSync(target)) fs.writeFileSync(target, content, { flag: 'wx' });
    this.cleanupOldHosts(directory, path.basename(target));
    this.hostPath = target; return target;
  }
  private cleanupOldHosts(directory: string, current: string): void {
    // 旧版本宿主不再需要；被杀毒软件占用而删除失败的，下次启动继续尝试。
    try {
      for (const name of fs.readdirSync(directory)) {
        if (name === current || !/^command-host-[0-9a-f]+\.exe$/.test(name)) continue;
        try { fs.rmSync(path.join(directory, name), { force: true }); } catch { /* 仍被旧进程占用 */ }
      }
    } catch { /* 清理失败不影响启动 */ }
  }
  execute: typeof execCommand = (command, timeoutSec, log, signal, options) => {
    const combined = signal ? AbortSignal.any([signal, this.lifecycle.signal]) : this.lifecycle.signal;
    if (combined.aborted) return Promise.resolve({ code: null, timedOut: false, outputTail: '' });
    const operation = this.run(command, timeoutSec, log, combined, options);
    this.operations.add(operation); void operation.finally(() => this.operations.delete(operation)); return operation;
  };
  private async run(command: string, timeoutSec: number, log: Logger, signal: AbortSignal,
    options?: { shell: 'cmd' | 'powershell'; cwd?: string }): Promise<ExecResult> {
    let temporary: string | undefined;
    try {
      const host = this.prepareHost();
      const windows = process.env.WINDIR || 'C:\\Windows';
      let executable = path.join(windows, 'System32', 'cmd.exe');
      let argumentsText = `/d /s /c "${command}"`;
      if (options?.shell === 'powershell') {
        executable = path.join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
        const script = `[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false); $ErrorActionPreference = 'Stop'; & {\n${command}\n}; $succeeded = $?; if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE }; if (-not $succeeded) { exit 1 }`;
        argumentsText = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')].map(quoteArgument).join(' ');
      } else if (options) {
        temporary = path.join(os.tmpdir(), `wintool-command-${randomUUID()}.cmd`);
        fs.writeFileSync(temporary, '@chcp 65001 >nul\r\n' + command.replace(/\r?\n/g, '\r\n') + '\r\n', 'utf8');
        argumentsText = `/d /s /c ""${temporary}""`;
      }
      return await new Promise<ExecResult>(resolve => {
        const child = spawn(host, [], { windowsHide: true, stdio: 'pipe' });
        const stdout = new OutputBuffer(); const stderr = new OutputBuffer();
        let result: Omit<ExecResult, 'outputTail'> = { code: null, timedOut: false };
        let receivedResult = false;
        let forceStop: NodeJS.Timeout | undefined;
        const stop = (): void => {
          if (child.stdin.writable) child.stdin.end('{"type":"cancel"}\n');
          // 宿主失去响应时直接结束宿主；Job 句柄关闭仍会由系统清理后代。
          forceStop ??= setTimeout(() => child.kill(), 5000);
        };
        const startup = setTimeout(() => { result.error = '命令宿主启动超时'; stop(); }, 10_000);
        const deadline = timeoutSec > 0 ? setTimeout(() => { result.timedOut = true; stop(); }, timeoutSec * 1000 + 15_000) : undefined;
        const lines = createInterface({ input: child.stdout });
        lines.on('line', line => {
          try {
            const frame = JSON.parse(line) as { type: string; data?: string; code?: number | null; timedOut?: boolean; error?: string; message?: string };
            if (frame.type === 'started') clearTimeout(startup);
            else if (frame.type === 'stdout' || frame.type === 'stderr') (frame.type === 'stdout' ? stdout : stderr).capture(Buffer.from(frame.data ?? '', 'base64'));
            else if (frame.type === 'error') { result.error = frame.message; stop(); }
            else if (frame.type === 'result') { receivedResult = true; result = { code: frame.code ?? null, timedOut: !!frame.timedOut, error: frame.error ?? result.error }; }
          } catch (error) { result.error = `命令宿主通信无效：${String(error)}`; stop(); }
        });
        child.stderr.on('data', (chunk: Buffer) => stderr.capture(chunk));
        child.stdin.on('error', error => { result.error ??= error.message; });
        child.on('error', error => { result.error = error.message; });
        signal.addEventListener('abort', stop, { once: true });
        child.once('close', async () => {
          clearTimeout(startup); clearTimeout(deadline); clearTimeout(forceStop); lines.close(); signal.removeEventListener('abort', stop);
          if (!receivedResult) result.error ??= '命令宿主未返回执行结果';
          try {
            const outputs = await Promise.all([stdout.read(log), stderr.read(log)]); const output = outputs.join('').trim();
            const marker = stdout.truncated || stderr.truncated || output.length > OUTPUT_LIMIT ? '(输出截断)\n' : '';
            let tail = output.slice(-(OUTPUT_LIMIT - marker.length));
            if (tail.length && tail.charCodeAt(0) >= 0xdc00 && tail.charCodeAt(0) <= 0xdfff) tail = tail.slice(1);
            resolve({ ...result, outputTail: marker + tail });
          } catch (error) { resolve({ ...result, outputTail: '', error: String(error) }); }
        });
        child.stdin.write(JSON.stringify({ executable, arguments: argumentsText, cwd: options?.cwd || this.dataDir, parentPid: process.pid, timeoutSec }) + '\n', 'utf8');
        if (signal.aborted) stop();
      });
    } catch (error) { return { code: null, timedOut: false, outputTail: '', error: String(error) }; }
    finally { if (temporary) { try { fs.unlinkSync(temporary); } catch (error) { log.warn('清理临时命令文件失败', error); } } }
  }
  async dispose(): Promise<void> { this.lifecycle.abort(); await Promise.allSettled([...this.operations]); }
}
let defaultSupervisor: CommandSupervisor | undefined;
/** 独立调用继续使用同一托管实现；应用入口显式注入自己的监督器以统一退出。 */
export function execCommand(command: string, timeoutSec: number, log: Logger, signal?: AbortSignal,
  options?: { shell: 'cmd' | 'powershell'; cwd?: string }): Promise<ExecResult> {
  return (defaultSupervisor ??= new CommandSupervisor(paths.dataDir)).execute(command, timeoutSec, log, signal, options);
}
