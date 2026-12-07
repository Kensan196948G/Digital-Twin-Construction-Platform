import type { AuditRecord, AuditType, Role } from './types';

export const GENESIS = 'GENESIS';

/** キー順を固定したJSON文字列（undefinedのキーは除く）。ハッシュの入力に使う。 */
export function canon(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((v) => canon(v)).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canon(obj[k])}`).join(',')}}`;
}

export async function sha256(text: string): Promise<string> {
  const buf = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export interface AuditInput {
  at: string;
  actor: string;
  role: Role;
  type: AuditType;
  target?: string;
  before?: unknown;
  after?: unknown;
  basis?: string;
}

/** 追記用レコードを作る。既存ログは変更しない（呼び出し側が末尾へ追加する）。 */
export async function makeRecord(
  log: readonly AuditRecord[],
  input: AuditInput,
): Promise<AuditRecord> {
  const prev = log.length ? (log[log.length - 1] as AuditRecord).hash : GENESIS;
  const rec: Omit<AuditRecord, 'hash'> = { ...input, seq: log.length + 1, prev };
  const hash = await sha256(prev + canon(rec));
  return Object.freeze({ ...rec, hash });
}

/** 連鎖を検証する。問題がなければ null、切れた位置があればその seq を返す。 */
export async function verifyChain(log: readonly AuditRecord[]): Promise<number | null> {
  let prev = GENESIS;
  let expectedSeq = 1;
  for (const r of log) {
    // 戻り値 null は「問題なし」。切れた位置は常に期待seq（1以上の整数）で返す。
    if (!r || typeof r !== 'object') return expectedSeq;
    const { hash, ...rest } = r;
    if (r.seq !== expectedSeq || r.prev !== prev) return expectedSeq;
    if (hash !== (await sha256(prev + canon(rest)))) return expectedSeq;
    prev = hash;
    expectedSeq += 1;
  }
  return null;
}
