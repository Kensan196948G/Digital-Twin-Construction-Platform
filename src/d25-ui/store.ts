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

let gate: Promise<unknown> = Promise.resolve();
let markFailed: (v: boolean) => void = () => undefined;
/** 前回データの復元に失敗した（壊れている・版が違う）とき true。 */
export const restoreFailed = new Promise<boolean>((res) => {
  markFailed = res;
});

async function put(db: IDBDatabase, key: string, val: string): Promise<void> {
  await new Promise<void>((res, rej) => {
    const tx = db.transaction('kv', 'readwrite');
    tx.objectStore('kv').put(val, key);
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
  });
}

/** 端末内のIndexedDBへ保存する（通信なし）。保存できない環境でも操作は止めない。 */
export async function saveLocal(site: Site): Promise<boolean> {
  try {
    await gate; // 復元（と退避）が終わるまで上書きしない
    await put(await open(), 'site', exportProject(site));
    return true;
  } catch {
    return false;
  }
}

/** 保存済みの現場を検証つきで復元する。無い・壊れている場合は null。 */
export function restoreLocal(): Promise<Site | null> {
  const p = doRestore();
  gate = p.catch(() => undefined);
  return p;
}

async function doRestore(): Promise<Site | null> {
  let raw: unknown;
  try {
    const db = await open();
    raw = await new Promise<unknown>((res, rej) => {
      const q = db.transaction('kv').objectStore('kv').get('site');
      q.onsuccess = () => res(q.result);
      q.onerror = () => rej(q.error);
    });
    if (typeof raw !== 'string') {
      markFailed(false);
      return null;
    }
    await put(db, 'site-prev', raw); // 直前の保存を1世代退避（以後の上書きで失われない）
  } catch {
    markFailed(false);
    return null;
  }
  try {
    const site = (await loadProject(JSON.parse(raw))).site;
    markFailed(false);
    return site;
  } catch {
    markFailed(true);
    return null;
  }
}
