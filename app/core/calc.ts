// Pay calculation (CONTRACT §3). Integers only; every rounding step is Math.floor.
import { formatUnits } from '../../src/payments/values.ts';
import { canonicalText, references, timesheetHash } from './hash.ts';
import { CoreError, isoWeek } from './time.ts';
import { CIS_PCT, type Expense, type PayLine, type PayRun, type Store } from './types.ts';

/** Demo scale (CONTRACT §1): £1 = 0.01 test USDC, so usdc_base = pence × 100. */
export function penceToUsdc(pence: number): string {
  if (!Number.isSafeInteger(pence) || pence < 0)
    throw new CoreError('BAD_AMOUNT', `Expected whole pence >= 0, got ${pence}`);
  return formatUnits(BigInt(pence) * 100n);
}

/**
 * The kit refuses more than 100 test USDC in one payout batch (src/payments/payouts.ts) and in one
 * transfer or invoice (`demoAmount`, src/payments/values.ts; both use `DEMO_MAX`). At demo scale
 * that is 1,000,000 pence (£10,000). Checked here so the routes answer a coded 400, not a 500.
 */
export const DEMO_MAX_PENCE = 1_000_000;

export function assertDemoCap(pence: number, what: string): void {
  if (pence > DEMO_MAX_PENCE) {
    const pounds = `£${(pence - (pence % 100)) / 100}.${String(pence % 100).padStart(2, '0')}`;
    throw new CoreError(
      'BAD_AMOUNT',
      `${what} is ${pounds}. The kit allows at most 100 test USDC (£10,000.00 at demo scale).`,
    );
  }
}

const byKey = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * CONTRACT v1.4: a worker's approved expenses dated in `period`, sorted by (date, id). Submitted and
 * rejected expenses are never paid. They are paid back only in a week the worker also has approved
 * hours, because the expenses ride in that worker's leg.
 */
export function approvedExpenses(
  store: Pick<Store, 'expenses'>,
  worker_id: string,
  period: string,
): Expense[] {
  return (store.expenses ?? [])
    .filter(
      (x) => x.worker_id === worker_id && x.status === 'approved' && isoWeek(x.date) === period,
    )
    .sort((a, b) => byKey(a.date, b.date) || byKey(a.id, b.id))
    .map((x) => {
      if (!Number.isSafeInteger(x.amount_pence) || x.amount_pence <= 0)
        throw new CoreError('BAD_AMOUNT', `Expense ${x.id} must be whole pence > 0`);
      return x;
    });
}

export function calcPayRun(
  store: Store,
  period: string,
  reserveWallet: string,
): Omit<PayRun, 'id' | 'status' | 'created_at'> {
  const approved = store.entries
    .filter((e) => e.status === 'approved' && isoWeek(e.date) === period)
    .sort((a, b) => byKey(a.worker_id, b.worker_id) || byKey(a.date, b.date) || byKey(a.id, b.id));
  if (!approved.length) throw new CoreError('NOTHING_APPROVED', `No approved hours in ${period}`);

  const workerIds = [...new Set(approved.map((e) => e.worker_id))].sort(byKey);
  const lines: PayLine[] = workerIds.map((wid) => {
    const worker = store.workers.find((w) => w.id === wid);
    if (!worker) throw new CoreError('UNKNOWN_WORKER', `No worker ${wid}`);
    const entries = approved.filter((e) => e.worker_id === wid);
    const days = entries.length;
    const minutes = worker.rate_type === 'hourly' ? entries.reduce((s, e) => s + e.minutes, 0) : 0;
    const gross =
      worker.rate_type === 'hourly'
        ? Math.floor((minutes * worker.rate_pence) / 60)
        : days * worker.rate_pence;
    const cis_pct = CIS_PCT[worker.cis_status];
    const cis = Math.floor((gross * cis_pct) / 100);
    const net = gross - cis;
    // v1.4: approved expenses ride in the same leg, after CIS (labour only) and outside the hash.
    const expenses = approvedExpenses(store, wid, period);
    const expensesPence = expenses.reduce((s, x) => s + x.amount_pence, 0);
    for (const n of [gross, cis, net, expensesPence, net + expensesPence])
      if (!Number.isSafeInteger(n)) throw new CoreError('BAD_AMOUNT', 'Amount out of range');
    return {
      worker_id: wid,
      wallet: worker.wallet,
      entry_ids: entries.map((e) => e.id),
      minutes,
      days,
      gross_pence: gross,
      cis_pct,
      cis_pence: cis,
      net_pence: net,
      // Only present with expenses, so a week without them is byte-identical to v1.3.
      ...(expenses.length
        ? { expense_ids: expenses.map((x) => x.id), expenses_pence: expensesPence }
        : {}),
      usdc: penceToUsdc(net + expensesPence),
      reference: `${wid}-${period}`,
    };
  });

  const expensesTotal = lines.reduce((s, l) => s + (l.expenses_pence ?? 0), 0);
  const totals: PayRun['totals'] = {
    gross_pence: lines.reduce((s, l) => s + l.gross_pence, 0),
    cis_pence: lines.reduce((s, l) => s + l.cis_pence, 0),
    net_pence: lines.reduce((s, l) => s + l.net_pence, 0),
    ...(expensesTotal ? { expenses_pence: expensesTotal } : {}),
  };
  // One SDP batch carries every worker leg (net + expenses); the reserve is its own transfer.
  assertDemoCap(
    lines.reduce((s, l) => s + l.net_pence + (l.expenses_pence ?? 0), 0),
    `The pay run for ${period} (net pay and expenses)`,
  );
  assertDemoCap(totals.cis_pence, `The CIS reserve for ${period}`);
  const hash = timesheetHash(canonicalText(store, { period, lines, totals }));
  const refs = references(period, hash);
  for (const l of lines) l.reference = refs.worker(l.worker_id);
  return {
    period,
    lines,
    totals,
    reserve: {
      wallet: reserveWallet,
      usdc: penceToUsdc(totals.cis_pence),
      reference: refs.reserve,
    },
    hash,
    payout_reference: refs.payout,
  };
}
