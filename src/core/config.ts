import * as fs from 'fs';
import { createHash, randomUUID } from 'crypto';
import { paths } from './paths';
import { Logger } from './logger';

const log = new Logger('config');
// 杀毒软件、编辑器或同步盘可能短暂持有目标文件；Windows 的原子替换会因此报占用。
const REPLACE_RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const REPLACE_WAIT_MS = [10, 20, 40, 80];
const sleepCell = new Int32Array(new SharedArrayBuffer(4));

export interface RootConfig {
  modules: Record<string, unknown>;
  [key: string]: unknown;
}

type ChangeListener = (root: RootConfig) => void;

export class ConfigStore {
  private root: RootConfig = { modules: {} };
  private listeners = new Set<ChangeListener>();
  private watcher: fs.FSWatcher | null = null;
  private reloadTimer: NodeJS.Timeout | null = null;
  private fileText = '';
  private rootJson = '';
  private writing = false;
  revision = 0;
  error = '';

  constructor(private validators: Record<string, (value: unknown) => void> = {},
    private defaults: RootConfig = { modules: {} }) {}

  load(): void {
    try {
      if (!fs.existsSync(paths.configPath)) {
        fs.writeFileSync(paths.configPath, JSON.stringify(this.defaults, null, 2), 'utf8');
        log.info(`已创建默认配置: ${paths.configPath}`);
      }
      this.reload();
    } catch (err) {
      log.error('配置加载失败,使用空配置', err);
      this.root = { modules: {} };
      this.error = err instanceof Error ? err.message : String(err);
    }
    // 初次配置错误也要监听，用户修正 JSON 后即可恢复，无需重启。
    this.watch();
  }

  parse(text: string): RootConfig {
    const parsed = JSON.parse(text.replace(/^\uFEFF/, '')) as RootConfig;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
      !parsed.modules || typeof parsed.modules !== 'object' || Array.isArray(parsed.modules)) {
      throw new Error('配置结构非法: 缺少 modules 对象');
    }
    for (const [id, validate] of Object.entries(this.validators)) {
      if (Object.hasOwn(parsed.modules, id)) validate(parsed.modules[id]);
    }
    return parsed;
  }

  snapshot(): object { return { text: this.fileText, revision: this.revision, error: this.error }; }

  private reload(): void {
    try {
      const text = fs.readFileSync(paths.configPath, 'utf8');
      // 没有变化时跳过 JSON 解析和序列化，文件监听与保存检查可以共用此入口。
      if (text === this.fileText && !this.error && this.revision > 0) return;
      if (text !== this.fileText || this.revision === 0) { this.fileText = text; this.revision++; }
      const next = this.parse(text);
      // 只序列化一次：既用于变更比较，也作为下次重载的缓存。
      const nextJson = JSON.stringify(next);
      const changed = nextJson !== this.rootJson;
      this.root = next;
      this.rootJson = nextJson;
      this.error = '';
      if (changed) {
        for (const cb of this.listeners) {
          try { cb(next); } catch (err) { log.error('配置变更回调出错', err); }
        }
      }
    } catch (err) {
      // 无效文件只更新错误提示和编辑文本，调度继续使用最后一份有效配置。
      this.error = err instanceof Error ? err.message : String(err);
      log.warn('配置重载失败,继续使用旧配置', err);
    }
  }

  checkRevision(revision: number | undefined, allowError = true): void {
    // 保存前同步读取，覆盖文件监听的防抖间隙，防止旧草稿覆盖外部编辑。
    this.reload();
    if (revision !== this.revision) {
      // 配置文件语法错误时，版本变化来自无效内容；直接提示修复文件，避免误报为并发修改。
      if (this.error && !allowError) throw new Error(`配置文件存在错误，无法保存：${this.error}`);
      throw new Error('配置已在其他位置修改，请重新载入后再保存。');
    }
  }

  saveText(text: string, revision: number): number {
    // 手工修复无效 JSON 时允许在版本未变的情况下直接提交新文本。
    return this.commit(revision, () => this.parse(text), true);
  }

  private commit(revision: number, build: () => RootConfig, allowError = true): number {
    // 同步提交期间不让变更监听器重入写入；版本检查必须与构造候选内容属于同一入口。
    if (this.writing) throw new Error('配置正在保存，请稍后重试。');
    this.writing = true;
    try {
      this.checkRevision(revision, allowError);
      this.write(build(), createHash('sha256').update(this.fileText).digest('hex'));
    } finally { this.writing = false; }
    this.reload();
    return this.revision;
  }

  private write(root: RootConfig, expectedHash: string): void {
    const text = JSON.stringify(root, null, 2) + '\n';
    this.parse(text);
    const temporary = paths.configPath + `.${randomUUID()}.tmp`;
    try {
      // 原子替换避免监听器或外部编辑器读到半截 JSON；成功落盘后才发布状态。
      fs.writeFileSync(temporary, text, 'utf8');
      // 临时文件写入也需要时间，替换前再检查一次，避免写盘期间覆盖外部修改。
      const current = fs.readFileSync(paths.configPath, 'utf8');
      if (createHash('sha256').update(current).digest('hex') !== expectedHash) {
        throw new Error('配置已在其他位置修改，请重新载入后再保存。');
      }
      this.replace(temporary);
    } catch (err) {
      try { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
      catch (cleanupError) { log.warn('临时配置文件清理失败', cleanupError); }
      throw err;
    }
  }

  /** 同步重试短暂的占用错误；保存是用户操作，异步化会扩散到整个配置 API。 */
  private replace(temporary: string): void {
    for (let attempt = 0; ; attempt++) {
      try { fs.renameSync(temporary, paths.configPath); return; }
      catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (!code || !REPLACE_RETRY_CODES.has(code) || attempt >= REPLACE_WAIT_MS.length) throw err;
        Atomics.wait(sleepCell, 0, 0, REPLACE_WAIT_MS[attempt]);
      }
    }
  }

  private watch(): void {
    if (this.watcher) return;
    try {
      // 监听所在目录:编辑器保存常以"重命名替换"方式写文件,监听单文件会丢事件
      const dir = paths.dataDir;
      this.watcher = fs.watch(dir, (_event, filename) => {
        if (filename && filename !== 'config.json') return;
        this.scheduleReload();
      });
      this.watcher.on('error', (err) => log.warn(`配置监听异常: ${err.message}`));
    } catch (err) {
      log.warn('无法监听配置文件变更(热重载不可用)', err);
    }
  }

  private scheduleReload(): void {
    if (this.reloadTimer) clearTimeout(this.reloadTimer);
    this.reloadTimer = setTimeout(() => {
      this.reloadTimer = null;
      this.reload();
    }, 500);
    this.reloadTimer.unref?.();
  }

  get<T>(moduleId: string): T | undefined {
    if (!Object.hasOwn(this.root.modules, moduleId)) return undefined;
    const value = this.root.modules[moduleId];
    // 调度会修改一次性任务的启用状态，副本避免未写入时就改变配置快照。
    return value === undefined ? undefined : structuredClone(value) as T;
  }

  /** 写回某个模块的配置(整段替换该命名空间) */
  saveModule(moduleId: string, value: unknown, expectedRevision: number): number {
    return this.commit(expectedRevision, () => {
      if (this.error) throw new Error('配置文件存在错误，请修正后再保存。');
      return { ...this.root, modules: { ...this.root.modules, [moduleId]: value } };
    }, false);
  }

  updateModule<T>(moduleId: string, update: (latest: T | undefined) => T): number {
    // 暂停等内部操作必须基于最新内容修改字段，不能把业务缓存中的整个模块覆盖回去。
    this.reload();
    return this.saveModule(moduleId, update(this.get<T>(moduleId)), this.revision);
  }

  onChange(cb: ChangeListener): () => void {
    this.listeners.add(cb);
    return () => { this.listeners.delete(cb); };
  }

  dispose(): void {
    this.watcher?.close();
    this.watcher = null;
    this.listeners.clear();
    if (this.reloadTimer) clearTimeout(this.reloadTimer);
    this.reloadTimer = null;
  }
}
