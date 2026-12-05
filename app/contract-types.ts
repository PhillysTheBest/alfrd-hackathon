// Stand-in for app/core/types.ts (Claude A) so the routes can be built and tested before it
// lands. Copied from coord/CONTRACT.md §2, §7 and §9. Delete this file and import from
// ./core/types.ts once that merges.

export type CisStatus = 'gross' | 'registered' | 'unregistered';

export interface Worker {
  id: string;
  name: string;
  wallet: string;
  rate_type: 'hourly' | 'day';
  rate_pence: number;
  cis_status: CisStatus;
}

export interface Site {
  id: string;
  name: string;
}

export type EntryStatus = 'submitted' | 'approved' | 'rejected';
export interface TimeEntry {
  id: string;
  worker_id: string;
  date: string;
  site_id: string;
  task: string;
  time_in: string;
  time_out: string;
  break_minutes: number;
  minutes: number;
  status: EntryStatus;
  decided_by?: string;
  decided_at?: string;
  reject_reason?: string;
}

export type PayRunStatus = 'draft' | 'pending' | 'paid' | 'partially_failed' | 'failed' | 'unknown';
export type LegStatus = 'pending' | 'processing' | 'confirmed' | 'finalized' | 'failed';
export type PayErrorCode =
  | 'ALREADY_PAID'
  | 'TERMS_CHANGED'
  | 'INSUFFICIENT_FUNDS'
  | 'NOT_CONFIGURED'
  | 'OUTCOME_UNKNOWN'
  | 'PROVIDER_ERROR';

export interface PayLine {
  worker_id: string;
  wallet: string;
  entry_ids: string[];
  minutes: number;
  days: number;
  gross_pence: number;
  cis_pct: 0 | 20 | 30;
  cis_pence: number;
  net_pence: number;
  usdc: string;
  reference: string;
  status?: LegStatus;
  signature?: string;
  error?: string;
}
export interface PayRun {
  id: string;
  period: string;
  status: PayRunStatus;
  lines: PayLine[];
  totals: { gross_pence: number; cis_pence: number; net_pence: number };
  reserve: {
    wallet: string;
    usdc: string;
    reference: string;
    status?: LegStatus;
    signature?: string;
  };
  hash: string;
  payout_reference: string;
  batch_id?: string;
  error?: { code: PayErrorCode; message: string };
  created_at: string;
  paid_at?: string;
}

export interface Store {
  workers: Worker[];
  sites: Site[];
  entries: TimeEntry[];
  payruns: PayRun[];
  paid_keys: Record<string, { run_id: string; signature: string }>;
}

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
  usdc: string;
  status: LegStatus;
  signature: string;
  explorer: string;
  hash: string;
  canonical: string;
  reserve_signature: string;
  reserve_explorer: string;
}
