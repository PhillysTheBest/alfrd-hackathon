import type { IncomingMessage, ServerResponse } from 'node:http';
import { explorer } from '../src/solana/transactions.ts';
import { calcPayRun } from './core/calc.ts';
import { createEntry } from './core/entries.ts';
import { payslipFor } from './core/payslip.ts';
import { alreadyPaid, attention, nextRunId, settleRun } from './core/runs.ts';
import { decideEntry, load, paidKey, save } from './core/store.ts';
import { isoWeek } from './core/time.ts';
import type {
  EntryStatus,
  PayErrorCode,
  PayRun,
  PayRunStatus,
  Payslip,
  Store,
  TimeEntry,
} from './core/types.ts';
import {
  createExpense,
  createJob,
  decideExpense,
  issuable,
  jobInvoices,
  putInvoice,
  removeInvoice,
  type ClientInvoice,
  type ExtrasStore,
  type InvoiceStatus,
} from './extras.ts';

export const ALFRD_PREFIX = '/api/alfrd/';

/** Where data/store.json lives. Tests pass an in-memory one. */
export interface StoreIO {
  load(): Store;
  save(store: Store): void;
}

export interface Tokens {
  payoutToken: string;
  reserveToken: string;
}
export interface LegCheck {
  matchesExpected: boolean;
  rejections: { code: string; reason: string }[];
  explorer: string;
}
/** app/pay (CONTRACT §7). Errors carry a PayErrorCode in `code`. */
export interface Pay {
  previewRun(run: PayRun): Promise<Tokens & { balance: string; fees: unknown }>;
  executeRun(run: PayRun, tokens: Tokens): Promise<PayRun>;
  refreshRun(run: PayRun): Promise<PayRun>;
  verifyLeg(signature: string, destination: string, usdc: string): Promise<LegCheck>;
  /** Client invoices (issue #39). Optional until app/pay has them; missing means NOT_CONFIGURED. */
  createInvoice?(invoice: ClientInvoice): Promise<IssuedInvoice>;
  invoiceStatus?(invoice: ClientInvoice): Promise<{ status: InvoiceStatus; signature?: string }>;
}
export interface IssuedInvoice {
  invoice_id: string;
  status: InvoiceStatus;
  expires_at?: string;
  /**
   * The payer's link. Shown once in the issue response, never stored or logged (kit rule). The kit
   * returns null when the call repeats one it already answered; the UI then says the link was shown.
   */
  payment_url: string | null;
  repeated?: boolean;
}

export interface RouteDeps {
  store?: StoreIO;
  pay: Pay;
  reserveWallet: string;
  /** Adds an `X-Alfrd-Mock: pay` header to every response so the UI can label it MOCK. */
  mockPay?: boolean;
  now?: () => number;
}

const MAX_BODY = 8192;
const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};
const PERIOD = /^\d{4}-W(0[1-9]|[1-4]\d|5[0-3])$/;
const ENTRY_STATUSES: readonly EntryStatus[] = ['submitted', 'approved', 'rejected'];
const ID = '[A-Za-z0-9_-]{1,64}';
// Runs whose money may already be moving. A new preview or pay for the week waits on them.
const IN_FLIGHT: readonly PayRunStatus[] = ['pending', 'unknown', 'partially_failed'];
const SETTLED: readonly (string | undefined)[] = ['confirmed', 'finalized'];
const REFRESH_INVOICE: readonly InvoiceStatus[] = ['awaiting_payment', 'unknown'];
const CODE_STATUS: Record<string, number> = {
  ALREADY_PAID: 409,
  TERMS_CHANGED: 409,
  INSUFFICIENT_FUNDS: 402,
  NOT_CONFIGURED: 503,
  OUTCOME_UNKNOWN: 409,
  PROVIDER_ERROR: 502,
  BAD_TIME: 400,
  BAD_DATE: 400,
  BAD_PERIOD: 400,
  NOTHING_APPROVED: 400,
  NOT_SUBMITTED: 409,
  DUPLICATE_DAY: 409,
  NOT_FOUND: 404,
  NOT_PAID: 404,
  HASH_MISMATCH: 409,
  BAD_AMOUNT: 400,
  BAD_STAGES: 400,
  STAGE_ORDER: 409,
  ALREADY_INVOICED: 409,
};

class RouteError extends Error {
  readonly status: number;
  readonly code: string;
  readonly extra: Record<string, unknown>;
  constructor(status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}
const badRequest = (message: string) => new RouteError(400, 'BAD_REQUEST', message);
const notFound = (message = 'Not found') => new RouteError(404, 'NOT_FOUND', message);

function errorCode(e: unknown): string | null {
  const code = e instanceof Error ? (e as { code?: unknown }).code : undefined;
  return typeof code === 'string' && Object.hasOwn(CODE_STATUS, code) ? code : null;
}
function toRouteError(e: unknown): RouteError {
  if (e instanceof RouteError) return e;
  const code = errorCode(e);
  if (code && e instanceof Error) return new RouteError(CODE_STATUS[code]!, code, e.message);
  return new RouteError(500, 'INTERNAL', 'Unexpected server error');
}

function guard(req: IncomingMessage): void {
  const host = req.headers.host;
  const port = req.socket.localPort;
  if (host !== `localhost:${port}` && host !== `127.0.0.1:${port}`)
    throw new RouteError(403, 'FORBIDDEN', 'Unexpected host');
  if (req.method !== 'GET' && req.method !== 'POST')
    throw new RouteError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed');
  if (req.method === 'POST') {
    if (req.headers.origin !== `http://${host}`)
      throw new RouteError(403, 'FORBIDDEN', 'Unexpected origin');
    const site = req.headers['sec-fetch-site'];
    if (site !== undefined && site !== 'same-origin')
      throw new RouteError(403, 'FORBIDDEN', 'Unexpected origin');
    if (req.headers['content-type']?.split(';')[0]?.trim() !== 'application/json')
      throw new RouteError(415, 'BAD_REQUEST', 'Send JSON');
  }
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new RouteError(413, 'BAD_REQUEST', 'Request too large');
    chunks.push(chunk);
  }
  let value: unknown;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw badRequest('Send a JSON object');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw badRequest('Send a JSON object');
  return value as Record<string, unknown>;
}

function text(body: Record<string, unknown>, key: string, max = 200): string {
  const v = body[key];
  if (typeof v !== 'string' || v.trim() === '' || v.length > max)
    throw badRequest(`${key} must be a non-empty string of at most ${max} characters`);
  return v.trim();
}
function shortText(body: Record<string, unknown>, key: string): string {
  const v = body[key];
  if (typeof v !== 'string' || v.length > 64) throw badRequest(`${key} must be a string`);
  return v;
}
function period(v: unknown): string {
  if (typeof v !== 'string' || !PERIOD.test(v)) throw badRequest('period must look like 2026-W49');
  return v;
}

/** CONTRACT §8 0r: the batch settled and only the CIS reserve failed, so the reserve alone may be retried. */
function reserveRetry(run: PayRun): boolean {
  return (
    run.status === 'partially_failed' &&
    run.reserve.status === 'failed' &&
    run.lines.every((l) => SETTLED.includes(l.status))
  );
}

/**
 * Whether the store still gives the amounts a stored run was previewed (or sent) with. The hash
 * covers hours only, so expenses (v1.4, outside the hash) are compared line by line as well.
 */
function sameTerms(run: PayRun, calc: Omit<PayRun, 'id' | 'status' | 'created_at'>): boolean {
  const terms = (r: Pick<PayRun, 'lines' | 'totals'>) =>
    JSON.stringify([
      r.lines.map((l) => [l.worker_id, l.usdc, l.expense_ids ?? []]),
      r.totals.expenses_pence ?? 0,
    ]);
  return calc.hash === run.hash && terms(calc) === terms(run);
}

function withStatus(run: PayRun, status: PayRunStatus): PayRun {
  const { error: _drop, ...rest } = run;
  return { ...rest, status };
}

export function createAlfrdRoutes(deps: RouteDeps) {
  const { pay } = deps;
  const io: StoreIO = deps.store ?? { load: () => load(), save: (s) => save(s) };
  const now = deps.now ?? Date.now;
  const stamp = () => new Date(now()).toISOString();

  // One process owns data/store.json, so a promise chain is enough to keep
  // read-modify-write sequences from interleaving.
  let queue: Promise<unknown> = Promise.resolve();
  function locked<T>(work: () => Promise<T>): Promise<T> {
    const next = queue.then(work, work);
    queue = next.catch(() => undefined);
    return next;
  }

  // The original signatures and Explorer links for a week, so a refused repeat can show them.
  function paidLinks(store: Store, week: string) {
    return Object.entries(store.paid_keys)
      .filter(([key]) => key.endsWith(`:${week}`))
      .map(([key, v]) => ({
        worker_id: key.slice(0, key.lastIndexOf(':')),
        run_id: v.run_id,
        signature: v.signature,
        explorer: explorer(v.signature),
      }));
  }
  function paidError(store: Store, week: string, run?: PayRun): RouteError {
    return new RouteError(409, 'ALREADY_PAID', `${week} has already been paid.`, {
      paid: paidLinks(store, week),
      ...(run ? { run } : {}),
    });
  }
  function inFlight(store: Store, week: string): PayRun | undefined {
    return store.payruns.find((r) => r.period === week && IN_FLIGHT.includes(r.status));
  }
  function runInProgress(run: PayRun): RouteError {
    return new RouteError(
      409,
      'RUN_IN_PROGRESS',
      `Pay run ${run.id} is ${run.status}. Check its status before doing anything else for ${run.period}.`,
      { run },
    );
  }
  /**
   * CONTRACT §8 (v1.4.2): the provider refused this week's payout. The kit keeps the intent
   * payrun-<period> with the refused terms, so the retry must be the same request: until it is
   * paid, no hours or expenses of the week may change. A failed run previewed again stays a
   * draft that carries the refusal in `error`, and stays locked too.
   */
  function refusedRun(store: Store, week: string): PayRun | undefined {
    return store.payruns.find(
      (r) =>
        r.period === week &&
        (r.status === 'failed' || (r.status === 'draft' && r.error?.code === 'PROVIDER_ERROR')),
    );
  }
  function retryFirst(run: PayRun): RouteError {
    return new RouteError(
      409,
      'RUN_IN_PROGRESS',
      `Retry the failed run first (same references); hours can't change until it's paid. Pay run ${run.id} for ${run.period} was refused by the provider.`,
      { run },
    );
  }
  /** Hours and expenses of `week` may change only while nothing for it was sent or refused. */
  function assertWeekOpen(store: Store, week: string): void {
    const running = inFlight(store, week);
    if (running) throw runInProgress(running);
    const refused = refusedRun(store, week);
    if (refused) throw retryFirst(refused);
  }
  function putRun(store: Store, run: PayRun): void {
    const i = store.payruns.findIndex((r) => r.id === run.id);
    if (i === -1) store.payruns.push(run);
    else store.payruns[i] = run;
  }

  function addEntry(body: Record<string, unknown>): Promise<TimeEntry> {
    const breakMinutes = body.break_minutes;
    if (typeof breakMinutes !== 'number')
      throw badRequest('break_minutes must be a whole number of minutes');
    const input = {
      worker_id: shortText(body, 'worker_id'),
      date: shortText(body, 'date'),
      site_id: shortText(body, 'site_id'),
      task: text(body, 'task'),
      time_in: shortText(body, 'time_in'),
      time_out: shortText(body, 'time_out'),
      break_minutes: breakMinutes,
    };
    return locked(async () => {
      const store = io.load();
      const entry = createEntry(store, input);
      io.save(store);
      return entry;
    });
  }

  function decide(entryId: string, body: Record<string, unknown>, approve: boolean) {
    const manager = text(body, 'manager', 100);
    const reason = approve ? undefined : text(body, 'reason', 500);
    return locked(async () => {
      const store = io.load();
      const found = store.entries.find((e) => e.id === entryId);
      // Changing hours while that week's money may be moving would make the paid hash a lie, and
      // after a refusal it would make the same-reference retry impossible.
      if (found) assertWeekOpen(store, isoWeek(found.date));
      let entry: TimeEntry;
      try {
        entry = decideEntry(
          store,
          entryId,
          reason === undefined ? { status: 'approved' } : { status: 'rejected', reason },
          manager,
          new Date(now()),
        );
      } catch (e) {
        // A closed week: show the original payments, as every ALREADY_PAID body does (§9).
        if (found && errorCode(e) === 'ALREADY_PAID') throw paidError(store, isoWeek(found.date));
        throw e;
      }
      io.save(store);
      return entry;
    });
  }

  function preview(week: string) {
    if (deps.reserveWallet.trim() === '')
      throw new RouteError(503, 'NOT_CONFIGURED', 'Set ALFRD_TAX_RESERVE_ADDRESS and restart.');
    return locked(async () => {
      const store = io.load();
      const running = inFlight(store, week);
      if (running && reserveRetry(running)) {
        // 0r: no recalculation. The stored run keeps its id, references and status.
        if (!sameTerms(running, calcPayRun(store, week, running.reserve.wallet)))
          throw new RouteError(
            409,
            'TERMS_CHANGED',
            `Approved hours or expenses for ${week} changed since the run was paid. Nothing will be resent.`,
          );
        const { payoutToken, reserveToken, balance } = await pay.previewRun(running);
        return { run: running, tokens: { payoutToken, reserveToken }, balance };
      }
      if (running) throw runInProgress(running);
      const calc = calcPayRun(store, week, deps.reserveWallet);
      if (
        alreadyPaid(
          store,
          week,
          calc.lines.map((l) => l.worker_id),
        )
      )
        throw paidError(store, week);
      // A draft or failed run for the week is previewed again in place: same id, same references.
      const previous = store.payruns.find(
        (r) => r.period === week && (r.status === 'draft' || r.status === 'failed'),
      );
      const id = previous?.id ?? nextRunId(store, week);
      // A refused run keeps its refusal on the new draft, so the week stays locked (§8) until paid.
      const refusal = previous?.error?.code === 'PROVIDER_ERROR' ? { error: previous.error } : {};
      const run: PayRun = { ...calc, id, status: 'draft', ...refusal, created_at: stamp() };
      const { payoutToken, reserveToken, balance } = await pay.previewRun(run);
      putRun(store, run);
      io.save(store);
      return { run, tokens: { payoutToken, reserveToken }, balance };
    });
  }

  function execute(runId: string, body: Record<string, unknown>) {
    const raw = body.tokens;
    const tokens = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
    // An empty payoutToken is how previewRun says the batch was already accepted and only the
    // reserve is left to send. §8 4a: it is accepted only for a reserve retry (checked below).
    if (typeof tokens.payoutToken !== 'string') throw badRequest('tokens.payoutToken is required');
    if (typeof tokens.reserveToken !== 'string')
      throw badRequest('tokens.reserveToken is required');
    const approved: Tokens = {
      payoutToken: tokens.payoutToken,
      reserveToken: tokens.reserveToken,
    };
    return locked(async () => {
      const store = io.load();
      const draft = store.payruns.find((r) => r.id === runId);
      if (!draft) throw notFound('No such pay run');
      if (draft.status === 'paid') throw paidError(store, draft.period, draft);
      const retry = reserveRetry(draft);
      if (retry && (approved.payoutToken !== '' || approved.reserveToken === ''))
        throw badRequest('A CIS reserve retry sends an empty payoutToken and a reserveToken');
      if (IN_FLIGHT.includes(draft.status) && !retry) throw runInProgress(draft);
      if (draft.status !== 'draft' && !retry)
        throw new RouteError(409, 'NOT_PREVIEWED', `Preview ${draft.period} again before paying.`);
      // §8 4a: payoutToken "" is accepted only for a reserve retry. On a draft it would skip the batch.
      if (!retry && approved.payoutToken === '')
        throw badRequest(
          'tokens.payoutToken must be the preview token; "" is only for a reserve retry',
        );
      // Hours are in the hash; expenses are not, so sameTerms compares each leg's amount too.
      if (!sameTerms(draft, calcPayRun(store, draft.period, draft.reserve.wallet)))
        throw new RouteError(
          409,
          'TERMS_CHANGED',
          `Approved hours or expenses for ${draft.period} changed since the preview. Preview again.`,
        );
      // Record that money may be moving before asking the provider, so a crash mid-call leaves
      // "unknown" (check status, never resend) rather than a draft someone could pay again.
      putRun(store, {
        ...draft,
        status: 'unknown',
        error: { code: 'OUTCOME_UNKNOWN', message: 'Sent to the provider; no answer yet.' },
      });
      io.save(store);
      let run: PayRun;
      try {
        const sent = await pay.executeRun(draft, approved);
        // The batch was accepted, but the reserve can fail or be unknown. Keep that status and its
        // error, so the run isn't shown as pending with the reason dropped.
        run =
          sent.status === 'partially_failed' || sent.status === 'unknown'
            ? sent
            : withStatus(sent, 'pending');
      } catch (e) {
        const code = errorCode(e) as PayErrorCode | null;
        const message = e instanceof Error ? e.message : 'Unexpected error';
        if (
          code === 'TERMS_CHANGED' ||
          code === 'NOT_CONFIGURED' ||
          code === 'INSUFFICIENT_FUNDS'
        ) {
          putRun(store, draft);
          io.save(store);
          throw toRouteError(e);
        }
        if (code === 'ALREADY_PAID') {
          putRun(store, withStatus(draft, 'pending'));
          io.save(store);
          throw paidError(store, draft.period, withStatus(draft, 'pending'));
        }
        run =
          code === 'PROVIDER_ERROR'
            ? { ...draft, status: 'failed', error: { code, message } }
            : {
                ...draft,
                status: 'unknown',
                error: { code: 'OUTCOME_UNKNOWN', message },
              };
      }
      putRun(store, run);
      io.save(store);
      return run;
    });
  }

  function getRun(runId: string) {
    return locked(async () => {
      const store = io.load();
      const stored = store.payruns.find((r) => r.id === runId);
      if (!stored) throw notFound('No such pay run');
      if (!IN_FLIGHT.includes(stored.status)) return stored;
      let refreshed: PayRun;
      try {
        refreshed = await pay.refreshRun(stored);
      } catch (e) {
        if (errorCode(e) === 'OUTCOME_UNKNOWN') return stored;
        throw e;
      }
      // Core writes paid_keys per settled worker leg and puts the run back in the store.
      const run = settleRun(store, { ...refreshed, status: stored.status }, new Date(now()));
      io.save(store);
      return run;
    });
  }

  function addExpense(body: Record<string, unknown>) {
    const input = {
      worker_id: shortText(body, 'worker_id'),
      job_id: shortText(body, 'job_id'),
      date: shortText(body, 'date'),
      amount_pence: body.amount_pence,
      what: text(body, 'what'),
    };
    return locked(async () => {
      const store: ExtrasStore = io.load();
      const expense = createExpense(store, input);
      io.save(store);
      return expense;
    });
  }

  function decideX(id: string, body: Record<string, unknown>, approve: boolean) {
    const manager = text(body, 'manager', 100);
    const reason = approve ? undefined : text(body, 'reason', 500);
    return locked(async () => {
      const store: ExtrasStore = io.load();
      // CONTRACT v1.4, as for hours: an expense changes its worker's leg for isoWeek(date), so it
      // can't be decided while that week's money may be moving, or once the worker's week is paid.
      const found = (store.expenses ?? []).find((x) => x.id === id);
      if (found) {
        const week = isoWeek(found.date);
        assertWeekOpen(store, week);
        if (store.paid_keys[paidKey(found.worker_id, week)]) throw paidError(store, week);
      }
      const expense = decideExpense(
        store,
        id,
        reason === undefined ? { status: 'approved' } : { status: 'rejected', reason },
        manager,
        new Date(now()),
      );
      io.save(store);
      return expense;
    });
  }

  function addJob(body: Record<string, unknown>) {
    const input = {
      site_id: shortText(body, 'site_id'),
      client: text(body, 'client', 100),
      contract_pence: body.contract_pence,
      stages_pct: body.stages_pct,
    };
    return locked(async () => {
      const store: ExtrasStore = io.load();
      const job = createJob(store, input);
      io.save(store);
      return job;
    });
  }

  // Issuing moves no money, so a retry is safe; it reuses the reference and the kit dedupes it.
  function issueInvoice(jobId: string, label: string) {
    const create = pay.createInvoice;
    if (!create) throw new RouteError(503, 'NOT_CONFIGURED', 'Client invoices need app/pay.');
    return locked(async () => {
      const store: ExtrasStore = io.load();
      const draft = issuable(store, jobId, label);
      const previous = (store.invoices ?? []).find((i) => i.id === draft.id);
      // As with pay (§8 4b): record "unknown" first, so a crash mid-call is never shown as unsent.
      putInvoice(store, { ...draft, status: 'unknown', created_at: stamp() });
      io.save(store);
      let issued: IssuedInvoice;
      try {
        issued = await create.call(pay, draft);
      } catch (e) {
        const code = errorCode(e);
        if (code !== 'OUTCOME_UNKNOWN') {
          // Nothing was created, so put back what was there before. A stored draft would be
          // returned frozen by jobInvoices, and expenses approved later would miss the final.
          if (previous) putInvoice(store, previous);
          else removeInvoice(store, draft.id);
          io.save(store);
        }
        throw e;
      }
      const { payment_url, repeated: _r, ...stored } = issued;
      const invoice: ClientInvoice = { ...draft, ...stored, created_at: stamp() };
      putInvoice(store, invoice);
      io.save(store);
      return { ...invoice, payment_url };
    });
  }

  function getInvoice(id: string) {
    return locked(async () => {
      const store: ExtrasStore = io.load();
      const stored = (store.invoices ?? []).find((i) => i.id === id);
      if (!stored) throw notFound('No such invoice');
      // CONTRACT v1.4: refresh while awaiting payment, and while unknown (a create got no answer).
      if (!REFRESH_INVOICE.includes(stored.status) || !pay.invoiceStatus) return stored;
      let answer: { status: InvoiceStatus; signature?: string };
      try {
        answer = await pay.invoiceStatus(stored);
      } catch (e) {
        // Still no answer: show the stored invoice as it is, as getRun does.
        if (errorCode(e) === 'OUTCOME_UNKNOWN') return stored;
        throw e;
      }
      const { status, signature } = answer;
      const invoice: ClientInvoice = { ...stored, status, ...(signature ? { signature } : {}) };
      putInvoice(store, invoice);
      io.save(store);
      return invoice;
    });
  }

  async function payslip(workerId: string, week: string): Promise<Payslip> {
    return payslipFor(io.load(), workerId, week);
  }

  async function verify(workerId: string, week: string) {
    const store = io.load();
    const slip = payslipFor(store, workerId, week);
    const runId = store.paid_keys[paidKey(workerId, week)]?.run_id;
    const run = store.payruns.find((r) => r.id === runId);
    return {
      worker: await pay.verifyLeg(slip.signature, slip.worker.wallet, slip.usdc),
      reserve:
        run?.reserve.signature && run.totals.cis_pence > 0
          ? await pay.verifyLeg(run.reserve.signature, run.reserve.wallet, run.reserve.usdc)
          : null,
    };
  }

  async function route(req: IncomingMessage): Promise<unknown> {
    guard(req);
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname.slice(ALFRD_PREFIX.length);
    const get = req.method === 'GET';
    const post = req.method === 'POST';
    let m: RegExpExecArray | null;

    if (get && path === 'workers') return io.load().workers;
    if (get && path === 'sites') return io.load().sites;
    if (get && path === 'attention') return attention(io.load());
    if (path === 'entries') {
      if (post) return addEntry(await readBody(req));
      if (get) {
        const week = url.searchParams.get('period');
        const status = url.searchParams.get('status');
        if (status !== null && !ENTRY_STATUSES.includes(status as EntryStatus))
          throw badRequest('status must be submitted, approved or rejected');
        const wanted = week === null ? null : period(week);
        return io
          .load()
          .entries.filter(
            (e) =>
              (wanted === null || isoWeek(e.date) === wanted) &&
              (status === null || e.status === status),
          );
      }
    }
    if (post && (m = /^entries\/([A-Za-z0-9_-]{1,64})\/(approve|reject)$/.exec(path)))
      return decide(m[1]!, await readBody(req), m[2] === 'approve');
    if (path === 'expenses') {
      if (post) return addExpense(await readBody(req));
      if (get) {
        const week = url.searchParams.get('period');
        const status = url.searchParams.get('status');
        const job = url.searchParams.get('job_id');
        if (status !== null && !ENTRY_STATUSES.includes(status as EntryStatus))
          throw badRequest('status must be submitted, approved or rejected');
        const wanted = week === null ? null : period(week);
        return ((io.load() as ExtrasStore).expenses ?? []).filter(
          (x) =>
            (wanted === null || isoWeek(x.date) === wanted) &&
            (status === null || x.status === status) &&
            (job === null || x.job_id === job),
        );
      }
    }
    if (post && (m = new RegExp(`^expenses/(${ID})/(approve|reject)$`).exec(path)))
      return decideX(m[1]!, await readBody(req), m[2] === 'approve');
    if (path === 'jobs') {
      if (post) return addJob(await readBody(req));
      if (get) return (io.load() as ExtrasStore).jobs ?? [];
    }
    if (get && (m = new RegExp(`^jobs/(${ID})/invoices$`).exec(path)))
      return jobInvoices(io.load(), m[1]!);
    if (post && (m = new RegExp(`^jobs/(${ID})/invoices/(deposit|middle|final)$`).exec(path))) {
      await readBody(req);
      return issueInvoice(m[1]!, m[2]!);
    }
    if (get && (m = new RegExp(`^invoices/(${ID})$`).exec(path))) return getInvoice(m[1]!);
    if (post && path === 'payruns/preview') return preview(period((await readBody(req)).period));
    if (post && (m = /^payruns\/([A-Za-z0-9_-]{1,64})\/pay$/.exec(path)))
      return execute(m[1]!, await readBody(req));
    if (get && (m = /^payruns\/([A-Za-z0-9_-]{1,64})$/.exec(path))) return getRun(m[1]!);
    if (
      get &&
      (m = /^payslips\/([A-Za-z0-9_-]{1,64})\/([A-Za-z0-9_-]{1,16})(\/verify)?$/.exec(path))
    )
      return m[3] ? verify(m[1]!, period(m[2])) : payslip(m[1]!, period(m[2]));
    throw notFound();
  }

  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let status = 200;
    let body: unknown;
    try {
      body = await route(req);
    } catch (e) {
      const err = toRouteError(e);
      if (err.status === 500)
        console.error('alfrd route failed:', e instanceof Error ? e.message : 'non-Error thrown');
      status = err.status;
      body = { error: { code: err.code, message: err.message }, ...err.extra };
      res.setHeader('Connection', 'close');
    }
    const bytes = Buffer.from(JSON.stringify(body));
    res.writeHead(status, {
      ...SECURITY_HEADERS,
      ...(deps.mockPay ? { 'X-Alfrd-Mock': 'pay' } : {}),
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': bytes.length,
    });
    res.end(bytes);
  };
}
