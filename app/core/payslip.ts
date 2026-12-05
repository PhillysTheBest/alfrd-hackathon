// Payslip for one worker and week (CONTRACT §9). Read-only: everything comes from the store.
import { explorer } from '../../src/solana/transactions.ts';
import { canonicalText, timesheetHash } from './hash.ts';
import { paidKey } from './store.ts';
import { CoreError, isoWeek } from './time.ts';
import type { Payslip, Store } from './types.ts';

/** Throws NOT_FOUND (unknown worker), NOT_PAID (no paid_keys entry) or HASH_MISMATCH. */
export function payslipFor(store: Store, worker_id: string, period: string): Payslip {
  const worker = store.workers.find((w) => w.id === worker_id);
  if (!worker) throw new CoreError('NOT_FOUND', `No worker ${worker_id}`);
  const paid = store.paid_keys[paidKey(worker_id, period)];
  const run = paid && store.payruns.find((r) => r.id === paid.run_id);
  const line = run && run.lines.find((l) => l.worker_id === worker_id);
  if (!run || !line || !line.status || !line.signature)
    throw new CoreError('NOT_PAID', `${worker_id} has no confirmed payment for ${period}`);

  const canonical = canonicalText(store, run);
  if (timesheetHash(canonical) !== run.hash)
    throw new CoreError('HASH_MISMATCH', `Stored entries no longer match run ${run.id}`);

  const siteName = (id: string) => store.sites.find((s) => s.id === id)?.name ?? id;
  const days = store.entries
    .filter((e) => e.worker_id === worker_id && isoWeek(e.date) === period)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : 1))
    .map((e) => ({
      date: e.date,
      site: siteName(e.site_id),
      task: e.task,
      time_in: e.time_in,
      time_out: e.time_out,
      minutes: e.minutes,
      status: e.status,
      ...(e.reject_reason !== undefined ? { reject_reason: e.reject_reason } : {}),
    }));

  // v1.4: the expenses this leg paid back, as stored on the line (never recomputed).
  const expenses = (line.expense_ids ?? []).map((id) => {
    const x = (store.expenses ?? []).find((e) => e.id === id);
    if (!x) throw new CoreError('NOT_FOUND', `No expense ${id}`);
    return { id: x.id, date: x.date, job_id: x.job_id, what: x.what, amount_pence: x.amount_pence };
  });

  return {
    worker: {
      id: worker.id,
      name: worker.name,
      wallet: worker.wallet,
      rate_type: worker.rate_type,
      rate_pence: worker.rate_pence,
      cis_status: worker.cis_status,
    },
    period,
    days,
    gross_pence: line.gross_pence,
    cis_pct: line.cis_pct,
    cis_pence: line.cis_pence,
    net_pence: line.net_pence,
    ...(line.expense_ids?.length ? { expenses, expenses_pence: line.expenses_pence ?? 0 } : {}),
    usdc: line.usdc,
    status: line.status, // exactly as the provider reported it; never upgraded
    signature: line.signature,
    explorer: explorer(line.signature),
    hash: run.hash,
    canonical,
    // Empty until the reserve transfer has a signature.
    reserve_signature: run.reserve.signature ?? '',
    reserve_explorer: run.reserve.signature ? explorer(run.reserve.signature) : '',
  };
}
