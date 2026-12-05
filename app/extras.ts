// Worker expenses and 3-stage client invoices (issue #39, CONTRACT v1.4). `Expense` and
// `Store.expenses` live in app/core/types.ts because calcPayRun reads them: approved expenses ride
// in the worker's leg for isoWeek(date), outside CIS and the §4 hash. Jobs and invoices live here.
// Kit rules (nkemkaakah, 14:39): a payer link is shown once at creation and never stored; an
// invoice expires within 15-1440 minutes, so each stage is issued when it falls due.
import { assertDemoCap, penceToUsdc } from './core/calc.ts';
import { CoreError, isoWeek } from './core/time.ts';
import type { Expense, Store } from './core/types.ts';

export interface Job {
  id: string; // "job_leeds_14"
  site_id: string;
  client: string;
  contract_pence: number;
  stages_pct: number[]; // [30, 40, 30]; sums to 100
}

export type InvoiceStatus =
  | 'draft' // computed, not sent to the provider yet
  | 'awaiting_payment'
  | 'paid'
  | 'canceled'
  | 'expired'
  | 'unknown'; // the create call got no answer; issuing again reuses the reference
export const STAGE_LABELS = ['deposit', 'middle', 'final'] as const;

export interface ClientInvoice {
  id: string; // "inv-job_leeds_14-deposit"
  job_id: string;
  stage: number; // 1..3
  label: (typeof STAGE_LABELS)[number];
  pct: number;
  amount_pence: number; // the final stage adds the approved expenses on the job
  expense_ids: string[];
  usdc: string;
  reference: string; // = id; "-2", "-3"… when an expired or canceled stage is issued again
  status: InvoiceStatus;
  invoice_id?: string;
  expires_at?: string;
  signature?: string; // the payer's transfer, once paid
  created_at?: string;
}

/** The fields the extras add to data/store.json (`expenses?` is in core's Store). Optional, so an older store still loads. */
export interface ExtrasStore extends Store {
  jobs?: Job[];
  invoices?: ClientInvoice[];
}

const MAX_PENCE = 100_000_00; // £100,000: enough for any demo job, far from float trouble

function wholePence(v: unknown, name: string): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0 || v > MAX_PENCE)
    throw new CoreError('BAD_AMOUNT', `${name} must be whole pence from 1 to ${MAX_PENCE}`);
  return v;
}

export interface NewExpense {
  worker_id: string;
  job_id: string;
  date: string;
  amount_pence: unknown;
  what: string;
}

export function createExpense(store: ExtrasStore, input: NewExpense): Expense {
  if (!store.workers.some((w) => w.id === input.worker_id))
    throw new CoreError('NOT_FOUND', `No worker ${input.worker_id}`);
  if (!(store.jobs ?? []).some((j) => j.id === input.job_id))
    throw new CoreError('NOT_FOUND', `No job ${input.job_id}`);
  isoWeek(input.date); // validates the date
  const expenses = (store.expenses ??= []);
  const stem = `x_${input.worker_id.replace(/^w_/, '')}_`;
  const n = expenses.filter((x) => x.id.startsWith(stem)).length + 1;
  const expense: Expense = {
    id: `${stem}${n}`,
    worker_id: input.worker_id,
    job_id: input.job_id,
    date: input.date,
    amount_pence: wholePence(input.amount_pence, 'amount_pence'),
    what: input.what,
    status: 'submitted',
  };
  expenses.push(expense);
  return expense;
}

export function decideExpense(
  store: ExtrasStore,
  id: string,
  decision: { status: 'approved' } | { status: 'rejected'; reason: string },
  manager: string,
  at: Date,
): Expense {
  const expense = (store.expenses ?? []).find((x) => x.id === id);
  if (!expense) throw new CoreError('NOT_FOUND', `No expense ${id}`);
  if (expense.status !== 'submitted')
    throw new CoreError('NOT_SUBMITTED', `Expense ${id} is already ${expense.status}`);
  // A sent final invoice fixed the expenses it bills, so a later decision would not reach the client.
  if (sentFinal(store, expense.job_id))
    throw new CoreError(
      'ALREADY_INVOICED',
      `The final invoice for ${expense.job_id} has been sent. Add this expense to a new job.`,
    );
  expense.status = decision.status;
  expense.decided_by = manager;
  expense.decided_at = at.toISOString();
  if (decision.status === 'rejected') expense.reject_reason = decision.reason;
  return expense;
}

export interface NewJob {
  site_id: string;
  client: string;
  contract_pence: unknown;
  stages_pct?: unknown;
}

export function createJob(store: ExtrasStore, input: NewJob): Job {
  if (!store.sites.some((s) => s.id === input.site_id))
    throw new CoreError('NOT_FOUND', `No site ${input.site_id}`);
  const stages = input.stages_pct ?? [30, 40, 30];
  if (
    !Array.isArray(stages) ||
    stages.length !== STAGE_LABELS.length ||
    !stages.every((p) => Number.isInteger(p) && p > 0) ||
    stages.reduce((a: number, p: number) => a + p, 0) !== 100
  )
    throw new CoreError('BAD_STAGES', 'stages_pct must be 3 whole percentages that add up to 100');
  const contract = wholePence(input.contract_pence, 'contract_pence');
  // Each stage is one kit invoice, capped at 100 test USDC. Same split as jobInvoices.
  let billed = 0;
  (stages as number[]).forEach((pct, i) => {
    const stage = i === stages.length - 1 ? contract - billed : Math.floor((contract * pct) / 100);
    billed += stage;
    assertDemoCap(stage, `The ${STAGE_LABELS[i]} stage`);
  });
  const jobs = (store.jobs ??= []);
  const id = `job_${input.site_id.replace(/^site_/, '')}_${jobs.length + 1}`;
  const job: Job = {
    id,
    site_id: input.site_id,
    client: input.client,
    contract_pence: contract,
    stages_pct: stages as number[],
  };
  jobs.push(job);
  return job;
}

function sentFinal(store: ExtrasStore, jobId: string): boolean {
  return (store.invoices ?? []).some(
    (i) => i.job_id === jobId && i.stage === STAGE_LABELS.length && i.status !== 'draft',
  );
}

/**
 * The three stage invoices for a job. A stored invoice (sent, or tried) is returned as stored, so
 * its amount never moves after it reaches the provider. The rest are computed as drafts. Stage
 * amounts round down and the final takes the remainder, so the stages always add up to the
 * contract price exactly; the final also bills the job's approved expenses.
 */
export function jobInvoices(store: ExtrasStore, jobId: string): ClientInvoice[] {
  const job = (store.jobs ?? []).find((j) => j.id === jobId);
  if (!job) throw new CoreError('NOT_FOUND', `No job ${jobId}`);
  const expenses = (store.expenses ?? []).filter(
    (x) => x.job_id === job.id && x.status === 'approved',
  );
  let billed = 0;
  return STAGE_LABELS.map((label, i) => {
    const stage = i + 1;
    const pct = job.stages_pct[i]!;
    const last = stage === STAGE_LABELS.length;
    const labour = last
      ? job.contract_pence - billed
      : Math.floor((job.contract_pence * pct) / 100);
    billed += labour;
    const id = `inv-${job.id}-${label}`;
    const stored = (store.invoices ?? []).find((inv) => inv.id === id);
    if (stored) return stored;
    const extra = last ? expenses.reduce((a, x) => a + x.amount_pence, 0) : 0;
    return {
      id,
      job_id: job.id,
      stage,
      label,
      pct,
      amount_pence: labour + extra,
      expense_ids: last ? expenses.map((x) => x.id) : [],
      usdc: penceToUsdc(labour + extra),
      reference: id,
      status: 'draft',
    };
  });
}

/** Stages are billed in order, so a client never gets the final before the deposit is paid. */
export function issuable(store: ExtrasStore, jobId: string, label: string): ClientInvoice {
  const all = jobInvoices(store, jobId);
  const i = all.findIndex((inv) => inv.label === label);
  if (i === -1) throw new CoreError('NOT_FOUND', `No stage ${label}; use deposit, middle or final`);
  if (i > 0 && all[i - 1]!.status !== 'paid')
    throw new CoreError(
      'STAGE_ORDER',
      `Bill the ${all[i - 1]!.label} first and wait until it's paid.`,
    );
  const inv = all[i]!;
  // The final adds the job's approved expenses, which can take it over the kit's cap.
  if (inv.status === 'draft') assertDemoCap(inv.amount_pence, `The ${label} invoice`);
  if (inv.status === 'draft' || inv.status === 'unknown') return inv;
  if (inv.status === 'expired' || inv.status === 'canceled') {
    // The kit dedupes on the reference, so reissuing under the old one would return the dead invoice.
    const n = Number(/-(\d+)$/.exec(inv.reference.slice(inv.id.length))?.[1] ?? 1) + 1;
    const { invoice_id: _i, expires_at: _e, ...rest } = inv;
    return { ...rest, reference: `${inv.id}-${n}`, status: 'draft' };
  }
  throw new CoreError('ALREADY_INVOICED', `The ${label} invoice is already ${inv.status}.`);
}

export function putInvoice(store: ExtrasStore, invoice: ClientInvoice): void {
  const invoices = (store.invoices ??= []);
  const i = invoices.findIndex((x) => x.id === invoice.id);
  if (i === -1) invoices.push(invoice);
  else invoices[i] = invoice;
}

export function removeInvoice(store: ExtrasStore, id: string): void {
  store.invoices = (store.invoices ?? []).filter((x) => x.id !== id);
}
