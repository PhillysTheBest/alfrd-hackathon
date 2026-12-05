// alfrd data model. Copied from coord/CONTRACT.md §2 (and Payslip from §9, PayErrorCode from §7).
// Change the contract first, then this file.

export type CisStatus = 'gross' | 'registered' | 'unregistered'; // 0 / 20 / 30 %
export const CIS_PCT: Record<CisStatus, 0 | 20 | 30> = {
  gross: 0,
  registered: 20,
  unregistered: 30,
};

export interface Worker {
  id: string; // "w_a"
  name: string;
  wallet: string; // base58 public key
  rate_type: 'hourly' | 'day';
  rate_pence: number; // per hour if hourly, per day if day
  cis_status: CisStatus;
}

export interface Site {
  id: string;
  name: string;
} // "site_leeds_01"

export type EntryStatus = 'submitted' | 'approved' | 'rejected';
export interface TimeEntry {
  id: string; // "e_a_1"
  worker_id: string;
  date: string; // YYYY-MM-DD
  site_id: string;
  task: string; // free text, e.g. "Blockwork, plot 14"
  time_in: string; // "07:30"
  time_out: string; // "16:00"
  break_minutes: number;
  minutes: number; // = (time_out - time_in) - break_minutes, computed by core, > 0
  status: EntryStatus;
  decided_by?: string; // manager name, set on approve/reject
  decided_at?: string; // ISO timestamp
  reject_reason?: string;
}

// CONTRACT v1.4. A worker's receipt for materials or travel on a job. Approved expenses are paid back
// in the same worker leg as the hours for the ISO week of `date`, outside CIS and the §4 hash.
export interface Expense {
  id: string; // "x_a_1"
  worker_id: string;
  job_id: string;
  date: string; // YYYY-MM-DD; the pay run of isoWeek(date) pays it back
  amount_pence: number; // whole pence, > 0
  what: string; // "Mortar mix, 10 bags"
  status: EntryStatus;
  decided_by?: string;
  decided_at?: string;
  reject_reason?: string;
}

// CONTRACT §7. Lives here so core has no dependency on app/pay; app/pay re-exports it.
export type PayErrorCode =
  | 'ALREADY_PAID' // paid_keys hit, or the kit returned repeated: true
  | 'TERMS_CHANGED' // kit 409: same reference, different amounts → hours changed after paying
  | 'INSUFFICIENT_FUNDS' // employer balance < run total (checked by us before preview)
  | 'NOT_CONFIGURED' // kit 503: SDP not set up
  | 'OUTCOME_UNKNOWN' // kit intent status "unknown": do not resend; check status
  | 'PROVIDER_ERROR'; // SDP said no (intent status "error"); safe to retry with the SAME reference

// draft: preview only. pending: submitted to SDP, not all confirmed yet. paid: every worker
// transfer and the reserve transfer are confirmed or finalized. partially_failed / failed: see §8.
// unknown: we can't tell if SDP accepted it. NEVER resend with a new reference; check status.
export type PayRunStatus = 'draft' | 'pending' | 'paid' | 'partially_failed' | 'failed' | 'unknown';
export type LegStatus = 'pending' | 'processing' | 'confirmed' | 'finalized' | 'failed';
export interface PayLine {
  worker_id: string;
  wallet: string;
  entry_ids: string[]; // approved entries included
  minutes: number; // sum (hourly) or 0 (day)
  days: number; // count of approved entries
  gross_pence: number;
  cis_pct: 0 | 20 | 30;
  cis_pence: number;
  net_pence: number; // labour only: gross - cis
  // v1.4, present only when the worker has approved expenses this week (so older runs are unchanged)
  expense_ids?: string[];
  expenses_pence?: number; // outside CIS and the §4 hash
  usdc: string; // (net_pence + expenses_pence) at demo scale, e.g. "6.952000"
  reference: string; // per-recipient SDP reference: `${worker_id}-${period}`, e.g. "w_a-2026-W49"
  status?: LegStatus; // from the SDP batch
  signature?: string; // the on-chain transaction that paid this worker
  error?: string;
}
export interface PayRun {
  id: string; // "run_2026-W49_1"
  period: string; // "2026-W49"
  status: PayRunStatus;
  lines: PayLine[];
  totals: { gross_pence: number; cis_pence: number; net_pence: number; expenses_pence?: number };
  reserve: {
    wallet: string;
    usdc: string;
    reference: string;
    status?: LegStatus;
    signature?: string;
  };
  hash: string; // 64 hex, see §4
  payout_reference: string; // SDP batch reference: `payrun-${period}`, e.g. "payrun-2026-W49"
  batch_id?: string; // SDP transfer-batch id once accepted
  error?: { code: PayErrorCode; message: string };
  created_at: string;
  paid_at?: string;
}

export interface Store {
  // data/store.json
  workers: Worker[];
  sites: Site[];
  entries: TimeEntry[];
  payruns: PayRun[];
  paid_keys: Record<string, { run_id: string; signature: string }>; // key = `${worker_id}:${period}`, written when that worker's leg is confirmed
  expenses?: Expense[]; // v1.4; optional so an older store still loads
}

// CONTRACT §9
export interface Payslip {
  worker: Pick<Worker, 'id' | 'name' | 'wallet' | 'rate_type' | 'rate_pence' | 'cis_status'>;
  period: string;
  days: {
    date: string;
    site: string;
    task: string;
    time_in: string;
    time_out: string;
    minutes: number;
    status: EntryStatus;
    reject_reason?: string;
  }[];
  gross_pence: number;
  cis_pct: number;
  cis_pence: number;
  net_pence: number;
  // v1.4, present only when this leg paid back expenses
  expenses?: { id: string; date: string; job_id: string; what: string; amount_pence: number }[];
  expenses_pence?: number;
  usdc: string; // net_pence + expenses_pence at demo scale
  status: LegStatus;
  signature: string;
  explorer: string;
  hash: string;
  canonical: string;
  reserve_signature: string;
  reserve_explorer: string;
}
