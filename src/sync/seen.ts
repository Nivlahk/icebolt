/**
 * What this browser last saw of each Drive file. The file itself cannot prove
 * it is the newest copy, or that its owner turned encryption off; comparing it
 * with this record catches both on any device that has opened the file before.
 * Holds no user data: a file id, a flag and a counter.
 */
export interface SeenRecord {
  encrypted: boolean;
  saveNumber: number;
}

export interface SeenStore {
  get(fileId: string): SeenRecord | null;
  set(fileId: string, record: SeenRecord): void;
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Backed by localStorage; silently remembers nothing where storage is unavailable. */
export function createSeenStore(appId: string, storage?: StorageLike): SeenStore {
  const key = `icebolt:seen:${appId}`;
  const backing = (): StorageLike | null => {
    if (storage) return storage;
    try {
      return (globalThis as { localStorage?: StorageLike }).localStorage ?? null;
    } catch {
      return null;
    }
  };
  const read = (): Record<string, SeenRecord> => {
    try {
      const v = JSON.parse(backing()?.getItem(key) ?? '{}') as unknown;
      return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, SeenRecord>) : {};
    } catch {
      return {};
    }
  };
  return {
    get(fileId) {
      const all = read();
      const r = Object.prototype.hasOwnProperty.call(all, fileId) ? all[fileId] : undefined;
      return r && typeof r.encrypted === 'boolean' && Number.isSafeInteger(r.saveNumber) ? { encrypted: r.encrypted, saveNumber: r.saveNumber } : null;
    },
    set(fileId, record) {
      try {
        backing()?.setItem(key, JSON.stringify({ ...read(), [fileId]: record }));
      } catch {
        /* storage full or blocked: the check is simply skipped next time */
      }
    },
  };
}

export type SeenConcern = 'older-copy' | 'encryption-removed';

/** Compare a freshly pulled file with what this browser saw last. Each concern has an innocent explanation, so ask the user. */
export function seenConcerns(last: SeenRecord | null, now: SeenRecord): SeenConcern[] {
  if (!last) return [];
  const out: SeenConcern[] = [];
  if (last.encrypted && !now.encrypted) out.push('encryption-removed');
  if (now.saveNumber < last.saveNumber) out.push('older-copy');
  return out;
}
