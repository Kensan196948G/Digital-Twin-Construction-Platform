import { exportProject, loadProject, type Site } from '../d25';

const DB = 'd25-ui';

function open(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

/** 端末内のIndexedDBへ保存する（通信なし）。保存できない環境でも操作は止めない。 */
export async function saveLocal(site: Site): Promise<boolean> {
  try {
    const db = await open();
    await new Promise<void>((res, rej) => {
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put(exportProject(site), 'site');
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    return true;
  } catch {
    return false;
  }
}

/** 保存済みの現場を検証つきで復元する。無い・壊れている場合は null。 */
export async function restoreLocal(): Promise<Site | null> {
  try {
    const db = await open();
    const raw = await new Promise<unknown>((res, rej) => {
      const q = db.transaction('kv').objectStore('kv').get('site');
      q.onsuccess = () => res(q.result);
      q.onerror = () => rej(q.error);
    });
    if (typeof raw !== 'string') return null;
    return (await loadProject(JSON.parse(raw))).site;
  } catch {
    return null;
  }
}
