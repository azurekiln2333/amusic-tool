import type { DownloadListFile } from './download-list';

export const DOWNLOAD_PERSISTENCE_DATABASE = 'music-tool-downloads';
export const DOWNLOAD_PERSISTENCE_STORE = 'snapshots';
export const DOWNLOAD_PERSISTENCE_KEY = 'current';
export interface DownloadPersistence {
  load(): Promise<unknown>;
  save(snapshot: DownloadListFile): Promise<void>;
  close(): void;
}
/** IndexedDB only: no silent localStorage fallback with a smaller quota. */
export function createDownloadPersistence(factory: IDBFactory | undefined = globalThis.indexedDB): DownloadPersistence | null {
  if (!factory) return null;
  let db: IDBDatabase | null = null, closed = false;
  let opening: Promise<IDBDatabase> | null = null;
  function open(): Promise<IDBDatabase> {
    if (closed) return Promise.reject(new Error('下载列表存储已关闭'));
    if (db) return Promise.resolve(db);
    if (opening) return opening;
    opening = new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory!.open(DOWNLOAD_PERSISTENCE_DATABASE, 1);
      let settled = false;
      const timer = setTimeout(() => finish(new Error('下载列表存储打开超时')), 10000);
      const finish = (error?: Error): void => {
        if (settled) return;
        settled = true; clearTimeout(timer);
        if (error) reject(error);
        else if (closed) { request.result.close(); reject(new Error('下载列表存储已关闭')); }
        else { db = request.result; db.onversionchange = () => { db?.close(); db = null; }; resolve(db); }
      };
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(DOWNLOAD_PERSISTENCE_STORE)) request.result.createObjectStore(DOWNLOAD_PERSISTENCE_STORE);
      };
      request.onerror = () => finish(new Error('无法打开下载列表存储'));
      request.onblocked = () => finish(new Error('下载列表存储被其他页面阻塞'));
      request.onsuccess = () => { if (settled) request.result.close(); else finish(); };
    }).finally(() => { opening = null; });
    return opening;
  }
  async function transaction(mode: IDBTransactionMode, snapshot?: DownloadListFile): Promise<unknown> {
    const database = await open();
    return new Promise<unknown>((resolve, reject) => {
      const tx = database.transaction(DOWNLOAD_PERSISTENCE_STORE, mode);
      const store = tx.objectStore(DOWNLOAD_PERSISTENCE_STORE);
      const request = mode === 'readonly' ? store.get(DOWNLOAD_PERSISTENCE_KEY) : store.put(snapshot, DOWNLOAD_PERSISTENCE_KEY);
      const timer = setTimeout(() => { try { tx.abort(); } catch { /* Already settled. */ } reject(new Error('下载列表存储操作超时')); }, 10000);
      tx.oncomplete = () => { clearTimeout(timer); resolve(mode === 'readonly' ? request.result : undefined); };
      tx.onerror = tx.onabort = () => { clearTimeout(timer); reject(new Error('下载列表保存或读取失败，请导出 JSON 备份')); };
    });
  }
  return {
    load: () => transaction('readonly'),
    save: async (snapshot) => { await transaction('readwrite', snapshot); },
    close: () => { closed = true; db?.close(); db = null; },
  };
}
