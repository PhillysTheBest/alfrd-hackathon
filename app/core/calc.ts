// Pay calculation (CONTRACT §3). Integers only; every rounding step is Math.floor.
import { formatUnits } from '../../src/payments/values.ts';
import { canonicalText, references, timesheetHash } from './hash.ts';
import { CoreError, isoWeek } from './time.ts';
import { CIS_PCT, type PayLine, type PayRun, type Store } from './types.ts';

/** Demo scale (CONTRACT §1): £1 = 0.01 test USDC, so usdc_base = pence × 100. */
export function penceToUsdc(pence: number): string {
  if (!Number.isSafeInteger(pence) || pence < 0)
    throw new CoreError('BAD_AMOUNT', `Expected whole pence >= 0, got ${pence}`);
  return formatUnits(BigInt(pence) * 100n);
}

const byKey = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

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
    for (const n of [gross, cis, net])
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
      usdc: penceToUsdc(net),
      reference: `${wid}-${period}`,
    };
  });

  const totals = {
    gross_pence: lines.reduce((s, l) => s + l.gross_pence, 0),
    cis_pence: lines.reduce((s, l) => s + l.cis_pence, 0),
    net_pence: lines.reduce((s, l) => s + l.net_pence, 0),
  };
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
