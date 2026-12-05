// Pay-run bookkeeping (CONTRACT §8 steps 1 and 6, §9 /attention). Pure store logic, no SDP calls.
import { paidKey } from './store.ts';
import type { LegStatus, PayRun, Store, TimeEntry } from './types.ts';

const DONE: ReadonlySet<LegStatus | undefined> = new Set(['confirmed', 'finalized']);

/** "run_2026-W49_1", "run_2026-W49_2", ... */
export function nextRunId(store: Store, period: string): string {
  let n = 1;
  while (store.payruns.some((r) => r.id === `run_${period}_${n}`)) n++;
  return `run_${period}_${n}`;
}

/** §8 step 1: the paid_keys of every listed worker for this week, or null if any is unpaid. */
export function alreadyPaid(
  store: Store,
  period: string,
  worker_ids: string[],
): { worker_id: string; run_id: string; signature: string }[] | null {
  if (!worker_ids.length) return null;
  const hits = worker_ids.map((worker_id) => ({
    worker_id,
    hit: store.paid_keys[paidKey(worker_id, period)],
  }));
  if (hits.some((h) => !h.hit)) return null;
  return hits.map((h) => ({ worker_id: h.worker_id, ...h.hit! }));
}

/**
 * §8 step 6, after app/pay has written leg statuses onto `run`. Writes paid_keys for each worker
 * leg that is confirmed or finalized, then sets the run status from its legs:
 * all done → "paid"; any failed → "partially_failed"; otherwise unchanged ("pending", "unknown"
 * or "failed" from execute stay as they are until the provider reports legs).
 */
export function settleRun(store: Store, run: PayRun, now: Date = new Date()): PayRun {
  for (const line of run.lines)
    if (DONE.has(line.status) && line.signature)
      store.paid_keys[paidKey(line.worker_id, run.period)] ??= {
        run_id: run.id,
        signature: line.signature,
      };
  // With no CIS there is no reserve transfer (app/pay skips it), so the reserve isn't a leg.
  const legs = run.lines.map((l) => l.status);
  if (run.totals.cis_pence > 0) legs.push(run.reserve.status);
  if (legs.every((s) => DONE.has(s))) {
    run.status = 'paid';
    run.paid_at ??= now.toISOString();
  } else if (legs.some((s) => s === 'failed')) {
    run.status = 'partially_failed';
  }
  const i = store.payruns.findIndex((r) => r.id === run.id);
  if (i >= 0) store.payruns[i] = run;
  else store.payruns.push(run);
  return run;
}

/** §9 GET /api/alfrd/attention. `failed` includes partially_failed runs. */
export function attention(store: Store): {
  submitted: TimeEntry[];
  pending: PayRun[];
  failed: PayRun[];
  unknown: PayRun[];
} {
  return {
    submitted: store.entries.filter((e) => e.status === 'submitted'),
    pending: store.payruns.filter((r) => r.status === 'pending'),
    failed: store.payruns.filter((r) => r.status === 'failed' || r.status === 'partially_failed'),
    unknown: store.payruns.filter((r) => r.status === 'unknown'),
  };
}
