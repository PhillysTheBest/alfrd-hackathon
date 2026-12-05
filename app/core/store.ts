// JSON store at ALFRD_DATA_DIR/store.json (CONTRACT §2, §6). Writes go to a temp file, then rename.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { CoreError, isoWeek } from './time.ts';
import type { Store, TimeEntry } from './types.ts';

export function dataDir(): string {
  return resolve(process.env.ALFRD_DATA_DIR || './data');
}

export function emptyStore(): Store {
  return { workers: [], sites: [], entries: [], payruns: [], paid_keys: {} };
}

/** Reads store.json. A missing file is an empty store; a corrupt one throws. */
export function load(dir: string = dataDir()): Store {
  let raw: string;
  try {
    raw = readFileSync(join(dir, 'store.json'), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return emptyStore();
    throw e;
  }
  return { ...emptyStore(), ...(JSON.parse(raw) as Partial<Store>) };
}

export function save(store: Store, dir: string = dataDir()): void {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'store.json');
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(store, null, 2) + '\n');
  renameSync(tmp, file);
}

/** paid_keys key: `${worker_id}:${period}`. */
export function paidKey(worker_id: string, period: string): string {
  return `${worker_id}:${period}`;
}

/** True when any worker has been paid for this week, which closes it to approvals. */
export function weekHasPayment(store: Store, period: string): boolean {
  return Object.keys(store.paid_keys).some((k) => k.endsWith(`:${period}`));
}

/**
 * Approve or reject a submitted entry in place. Throws NOT_FOUND, NOT_SUBMITTED, or
 * ALREADY_PAID when the entry's week has any paid_keys entry (CONTRACT §9).
 */
export function decideEntry(
  store: Store,
  id: string,
  decision: { status: 'approved' } | { status: 'rejected'; reason: string },
  manager: string,
  now: Date = new Date(),
): TimeEntry {
  const entry = store.entries.find((e) => e.id === id);
  if (!entry) throw new CoreError('NOT_FOUND', `No entry ${id}`);
  if (weekHasPayment(store, isoWeek(entry.date)))
    throw new CoreError('ALREADY_PAID', `Week ${isoWeek(entry.date)} is already paid`);
  if (entry.status !== 'submitted')
    throw new CoreError('NOT_SUBMITTED', `Entry ${id} is ${entry.status}`);
  entry.status = decision.status;
  entry.decided_by = manager;
  entry.decided_at = now.toISOString();
  if (decision.status === 'rejected') entry.reject_reason = decision.reason;
  return entry;
}
