import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { date, id, note, record, state } from '../../src/payments/values.ts';

export const KINDS = ['transfer', 'payout', 'invoice', 'subscription'] as const;
export type Kind = (typeof KINDS)[number];
export const STATUSES = ['planned', 'submitted', 'accepted', 'unknown', 'error'] as const;
export type IntentStatus = (typeof STATUSES)[number];

// One record per external operation, written as `planned` before any SDP call. The input
// hash makes a reused reference with different terms a conflict instead of a new payment.
export interface Intent {
  schema: 1;
  kind: Kind;
  reference: string;
  inputHash: string;
  input: Record<string, unknown>;
  status: IntentStatus;
  providerId: string | null;
  result: Record<string, unknown> | null;
  failure: string | null;
  createdAt: string;
  updatedAt: string;
}

export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(',')}}`;
  return JSON.stringify(value);
}
export const hashInput = (input: unknown) =>
  createHash('sha256').update(canonical(input)).digest('hex');

export interface IntentStore {
  read(kind: Kind, reference: string): Promise<Intent | null>;
  write(intent: Intent): Promise<Intent>;
  list(limit: number): Promise<Intent[]>;
  // Serialises work per reference so two requests cannot both pass the "not sent yet" check.
  exclusive<T>(kind: Kind, reference: string, work: () => Promise<T>): Promise<T>;
}

function parseIntent(value: unknown): Intent {
  const r = record(value);
  if (r.schema !== 1) throw new Error('Unknown intent schema');
  return {
    schema: 1,
    kind: state(r.kind, KINDS),
    reference: id(r.reference),
    inputHash: id(r.inputHash),
    input: record(r.input),
    status: state(r.status, STATUSES),
    providerId: r.providerId === null ? null : id(r.providerId),
    result: r.result === null ? null : record(r.result),
    failure: r.failure === null ? null : (note(r.failure) ?? 'Failed'),
    createdAt: date(r.createdAt),
    updatedAt: date(r.updatedAt),
  };
}
const fileName = (kind: Kind, reference: string) =>
  `intent-${kind}-${id(reference).toLowerCase()}.json`;

export function createIntentStore(dir: string): IntentStore {
  const locks = new Map<string, Promise<unknown>>();
  async function load(path: string): Promise<Intent | null> {
    try {
      return parseIntent(JSON.parse(await readFile(path, 'utf8')));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
  }
  return {
    async read(kind, reference) {
      return load(join(dir, fileName(kind, reference)));
    },
    async write(intent) {
      const checked = parseIntent(intent);
      const path = join(dir, fileName(checked.kind, checked.reference));
      const temporary = `${path}.${randomBytes(6).toString('hex')}.tmp`;
      await mkdir(dir, { recursive: true });
      await writeFile(temporary, `${JSON.stringify(checked, null, 2)}\n`);
      await rename(temporary, path);
      return checked;
    },
    async list(limit) {
      let names: string[];
      try {
        names = await readdir(dir);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw e;
      }
      const found: Intent[] = [];
      for (const name of names.filter((n) => /^intent-[a-z]+-[a-z0-9_-]+\.json$/.test(n))) {
        try {
          const intent = await load(join(dir, name));
          if (intent) found.push(intent);
        } catch {
          /* A damaged entry is skipped here and refused when its reference is used. */
        }
      }
      return found.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, limit);
    },
    async exclusive(kind, reference, work) {
      const key = `${kind}:${reference.toLowerCase()}`;
      const previous = locks.get(key) ?? Promise.resolve();
      const run = previous.then(work, work);
      const tail = run.catch(() => undefined);
      locks.set(key, tail);
      try {
        return await run;
      } finally {
        if (locks.get(key) === tail) locks.delete(key);
      }
    },
  };
}
