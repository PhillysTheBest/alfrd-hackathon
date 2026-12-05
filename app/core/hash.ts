// Timesheet hash and references (CONTRACT §4, §7).
import { createHash } from 'node:crypto';
import { CoreError } from './time.ts';
import type { PayRun, Store } from './types.ts';

export type HashInput = Pick<PayRun, 'period' | 'lines' | 'totals'>;

/** Canonical text, exactly as CONTRACT §4: `\n`-joined with a trailing `\n`. */
export function canonicalText(store: Pick<Store, 'workers' | 'entries'>, run: HashInput): string {
  const out = ['ALFRD-PAYRUN-v1', `period=${run.period}`];
  const entryLines: string[] = [];
  for (const line of run.lines) {
    const worker = store.workers.find((w) => w.id === line.worker_id);
    if (!worker) throw new CoreError('UNKNOWN_WORKER', `No worker ${line.worker_id}`);
    for (const id of line.entry_ids) {
      const e = store.entries.find((x) => x.id === id);
      if (!e) throw new CoreError('UNKNOWN_ENTRY', `No entry ${id}`);
      const minutes = worker.rate_type === 'day' ? 0 : e.minutes;
      entryLines.push(
        `entry|${e.id}|${e.worker_id}|${e.date}|${e.site_id}|${minutes}|${worker.rate_type}|${worker.rate_pence}|${line.cis_pct}`,
      );
    }
  }
  out.push(...entryLines);
  for (const l of run.lines)
    out.push(`pay|${l.worker_id}|${l.gross_pence}|${l.cis_pence}|${l.net_pence}`);
  out.push(`reserve|${run.totals.cis_pence}`);
  return out.join('\n') + '\n';
}

/** Lowercase hex SHA-256 of the UTF-8 canonical text. */
export function timesheetHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

const REF = /^[A-Za-z0-9_-]{1,100}$/;
function ref(value: string): string {
  if (!REF.test(value)) throw new CoreError('BAD_REFERENCE', `Invalid reference "${value}"`);
  return value;
}

/** The fixed SDP references for a week. They never change for a period (CONTRACT §8). */
export function references(
  period: string,
  hash: string,
): { payout: string; worker: (worker_id: string) => string; reserve: string } {
  if (!/^[0-9a-f]{64}$/.test(hash)) throw new CoreError('BAD_HASH', 'Expected 64 lowercase hex');
  return {
    payout: ref(`payrun-${period}`),
    worker: (worker_id) => ref(`${worker_id}-${period}`),
    reserve: ref(`cis-${period}-${hash}`),
  };
}
