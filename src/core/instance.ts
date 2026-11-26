import * as path from 'path';
import { createHash } from 'crypto';
import { createConnection, createServer, type Server, type Socket } from 'net';
import { paths } from './paths';
import { Logger } from './logger';

const log = new Logger('instance');

/** 只以操作系统对命名管道的原子占用判定所有者，避免 PID 重用误判。 */
export class SingleInstance {
  private server: Server | null = null;
  private clients = new Set<Socket>();
  private pipe = `\\\\.\\pipe\\WinTool-${createHash('sha256')
    .update(path.resolve(paths.dataDir).toLowerCase()).digest('hex').slice(0, 20)}`;

  constructor(private onShow: () => void) {}

  async acquire(): Promise<boolean> {
    const server = createServer(socket => {
      this.clients.add(socket);
      socket.once('close', () => this.clients.delete(socket));
      socket.on('error', err => log.warn('显示请求通信失败', err));
      try { this.onShow(); } catch (err) { log.warn('显示主窗口失败', err); }
      socket.end('shown\n');
    });
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(this.pipe, () => { server.removeListener('error', reject); resolve(); });
      });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw err;
      await this.requestShow();
      return false;
    }
    this.server = server;
    server.on('error', err => log.error('单实例管道异常', err));
    return true;
  }

  private async requestShow(): Promise<void> {
    await new Promise<boolean>(resolve => {
      const client = createConnection(this.pipe);
      client.setTimeout(2000);
      client.once('data', () => { resolve(true); client.destroy(); });
      client.once('error', () => { resolve(false); client.destroy(); });
      client.once('timeout', () => { resolve(false); client.destroy(); });
      client.once('close', () => resolve(false));
    });
  }

  async dispose(): Promise<void> {
    const server = this.server;
    this.server = null;
    for (const client of this.clients) client.destroy();
    if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  }
}
