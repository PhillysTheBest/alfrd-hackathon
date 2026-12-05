import type { IncomingMessage, ServerResponse } from 'node:http';
import { explorer } from '../src/solana/transactions.ts';
import type {
  EntryStatus,
  LegStatus,
  PayErrorCode,
  PayRun,
  PayRunStatus,
  Payslip,
  Store,
  TimeEntry,
} from './contract-types.ts';

export const ALFRD_PREFIX = '/api/alfrd/';

/**
 * The parts of app/core the routes call. Injected so tests can fake it. Core throws errors with
 * a string `code` (BAD_TIME, NOTHING_APPROVED, NOT_PAID, ...), mapped below to HTTP statuses.
 */
export interface Core {
  load(): Store | Promise<Store>;
  save(store: Store): void | Promise<void>;
  minutesWorked(timeIn: string, timeOut: string, breakMinutes: number): number;
  isoWeek(date: string): string;
  calcPayRun(
    store: Store,
    period: string,
    reserveWallet: string,
  ): Omit<PayRun, 'id' | 'status' | 'created_at'>;
  decideEntry(
    store: Store,
    id: string,
    decision: { status: 'approved' } | { status: 'rejected'; reason: string },
    manager: string,
    now: Date,
  ): TimeEntry;
  payslipFor(store: Store, workerId: string, period: string): Payslip;
  paidKey(workerId: string, period: string): string;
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
}

export interface RouteDeps {
  core: Core;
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
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const PERIOD = /^\d{4}-W(0[1-9]|[1-4]\d|5[0-3])$/;
const DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const ENTRY_STATUSES: readonly EntryStatus[] = ['submitted', 'approved', 'rejected'];
const SETTLED: readonly (LegStatus | undefined)[] = ['confirmed', 'finalized'];
// Runs whose money may already be moving. A new preview or pay for the week waits on them.
const IN_FLIGHT: readonly PayRunStatus[] = ['pending', 'unknown', 'partially_failed'];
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
  NOT_FOUND: 404,
  NOT_PAID: 404,
  HASH_MISMATCH: 409,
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
function matching(body: Record<string, unknown>, key: string, pattern: RegExp): string {
  const v = body[key];
  if (typeof v !== 'string' || !pattern.test(v)) throw badRequest(`${key} is not valid`);
  return v;
}
function period(v: unknown): string {
  if (typeof v !== 'string' || !PERIOD.test(v)) throw badRequest('period must look like 2026-W49');
  return v;
}

function withStatus(run: PayRun, status: PayRunStatus): PayRun {
  const { error: _drop, ...rest } = run;
  return { ...rest, status };
}

export function createAlfrdRoutes(deps: RouteDeps) {
  const { core, pay } = deps;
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
  function alreadyPaid(store: Store, week: string, run?: PayRun): RouteError {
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
  function putRun(store: Store, run: PayRun): void {
    const i = store.payruns.findIndex((r) => r.id === run.id);
    if (i === -1) store.payruns.push(run);
    else store.payruns[i] = run;
  }

  // CONTRACT §8 step 6. paid_keys is written per worker as soon as that worker's leg settles.
  function settle(store: Store, run: PayRun): PayRun {
    for (const line of run.lines)
      if (SETTLED.includes(line.status) && line.signature)
        store.paid_keys[core.paidKey(line.worker_id, run.period)] ??= {
          run_id: run.id,
          signature: line.signature,
        };
    const legs = run.lines.map((l) => l.status);
    if (run.totals.cis_pence > 0) legs.push(run.reserve.status);
    if (legs.every((s) => SETTLED.includes(s)))
      return { ...withStatus(run, 'paid'), paid_at: run.paid_at ?? stamp() };
    if (legs.some((s) => s === 'failed')) return withStatus(run, 'partially_failed');
    if (legs.some((s) => s !== undefined)) return withStatus(run, 'pending');
    return run;
  }

  async function createEntry(body: Record<string, unknown>): Promise<TimeEntry> {
    const workerId = matching(body, 'worker_id', ID);
    const siteId = matching(body, 'site_id', ID);
    const date = matching(body, 'date', DATE);
    const task = text(body, 'task');
    const timeIn = matching(body, 'time_in', TIME);
    const timeOut = matching(body, 'time_out', TIME);
    const breakMinutes = body.break_minutes;
    if (typeof breakMinutes !== 'number' || !Number.isInteger(breakMinutes) || breakMinutes < 0)
      throw badRequest('break_minutes must be a whole number of minutes');
    const minutes = core.minutesWorked(timeIn, timeOut, breakMinutes);
    return locked(async () => {
      const store = await core.load();
      if (!store.workers.some((w) => w.id === workerId)) throw badRequest('Unknown worker_id');
      if (!store.sites.some((s) => s.id === siteId)) throw badRequest('Unknown site_id');
      if (
        store.entries.some(
          (e) => e.worker_id === workerId && e.date === date && e.status !== 'rejected',
        )
      )
        throw new RouteError(409, 'DUPLICATE_DAY', `${workerId} already has hours for ${date}.`);
      const prefix = `e_${workerId.replace(/^w_/, '')}_`;
      let n = store.entries.filter((e) => e.id.startsWith(prefix)).length + 1;
      while (store.entries.some((e) => e.id === `${prefix}${n}`)) n++;
      const entry: TimeEntry = {
        id: `${prefix}${n}`,
        worker_id: workerId,
        date,
        site_id: siteId,
        task,
        time_in: timeIn,
        time_out: timeOut,
        break_minutes: breakMinutes,
        minutes,
        status: 'submitted',
      };
      store.entries.push(entry);
      await core.save(store);
      return entry;
    });
  }

  function decide(entryId: string, body: Record<string, unknown>, approve: boolean) {
    const manager = text(body, 'manager', 100);
    const reason = approve ? undefined : text(body, 'reason', 500);
    return locked(async () => {
      const store = await core.load();
      const found = store.entries.find((e) => e.id === entryId);
      // Changing hours while that week's money may be moving would make the paid hash a lie.
      const running = found && inFlight(store, core.isoWeek(found.date));
      if (running) throw runInProgress(running);
      const entry = core.decideEntry(
        store,
        entryId,
        reason === undefined ? { status: 'approved' } : { status: 'rejected', reason },
        manager,
        new Date(now()),
      );
      await core.save(store);
      return entry;
    });
  }

  function preview(week: string) {
    if (deps.reserveWallet.trim() === '')
      throw new RouteError(503, 'NOT_CONFIGURED', 'Set ALFRD_TAX_RESERVE_ADDRESS and restart.');
    return locked(async () => {
      const store = await core.load();
      const running = inFlight(store, week);
      if (running) throw runInProgress(running);
      const calc = core.calcPayRun(store, week, deps.reserveWallet);
      if (calc.lines.length === 0)
        throw new RouteError(400, 'NOTHING_APPROVED', `No approved hours in ${week}.`);
      if (calc.lines.every((l) => store.paid_keys[core.paidKey(l.worker_id, week)]))
        throw alreadyPaid(store, week);
      // A draft or failed run for the week is previewed again in place: same id, same references.
      const previous = store.payruns.find(
        (r) => r.period === week && (r.status === 'draft' || r.status === 'failed'),
      );
      const id =
        previous?.id ?? `run_${week}_${store.payruns.filter((r) => r.period === week).length + 1}`;
      const run: PayRun = { ...calc, id, status: 'draft', created_at: stamp() };
      const { payoutToken, reserveToken, balance } = await pay.previewRun(run);
      putRun(store, run);
      await core.save(store);
      return { run, tokens: { payoutToken, reserveToken }, balance };
    });
  }

  function execute(runId: string, body: Record<string, unknown>) {
    const raw = body.tokens;
    const tokens = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
    if (typeof tokens.payoutToken !== 'string' || tokens.payoutToken === '')
      throw badRequest('tokens.payoutToken is required');
    if (typeof tokens.reserveToken !== 'string')
      throw badRequest('tokens.reserveToken is required');
    const approved: Tokens = {
      payoutToken: tokens.payoutToken,
      reserveToken: tokens.reserveToken,
    };
    return locked(async () => {
      const store = await core.load();
      const draft = store.payruns.find((r) => r.id === runId);
      if (!draft) throw notFound('No such pay run');
      if (draft.status === 'paid') throw alreadyPaid(store, draft.period, draft);
      if (IN_FLIGHT.includes(draft.status)) throw runInProgress(draft);
      if (draft.status !== 'draft')
        throw new RouteError(409, 'NOT_PREVIEWED', `Preview ${draft.period} again before paying.`);
      if (core.calcPayRun(store, draft.period, draft.reserve.wallet).hash !== draft.hash)
        throw new RouteError(
          409,
          'TERMS_CHANGED',
          `Approved hours for ${draft.period} changed since the preview. Preview again.`,
        );
      // Record that money may be moving before asking the provider, so a crash mid-call leaves
      // "unknown" (check status, never resend) rather than a draft someone could pay again.
      putRun(store, {
        ...draft,
        status: 'unknown',
        error: { code: 'OUTCOME_UNKNOWN', message: 'Sent to the provider; no answer yet.' },
      });
      await core.save(store);
      let run: PayRun;
      try {
        run = withStatus(await pay.executeRun(draft, approved), 'pending');
      } catch (e) {
        const code = errorCode(e) as PayErrorCode | null;
        const message = e instanceof Error ? e.message : 'Unexpected error';
        if (
          code === 'TERMS_CHANGED' ||
          code === 'NOT_CONFIGURED' ||
          code === 'INSUFFICIENT_FUNDS'
        ) {
          putRun(store, draft);
          await core.save(store);
          throw toRouteError(e);
        }
        if (code === 'ALREADY_PAID') {
          putRun(store, withStatus(draft, 'pending'));
          await core.save(store);
          throw alreadyPaid(store, draft.period, withStatus(draft, 'pending'));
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
      await core.save(store);
      return run;
    });
  }

  function getRun(runId: string) {
    return locked(async () => {
      const store = await core.load();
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
      const run = settle(store, { ...refreshed, status: stored.status });
      putRun(store, run);
      await core.save(store);
      return run;
    });
  }

  async function payslip(workerId: string, week: string): Promise<Payslip> {
    return core.payslipFor(await core.load(), workerId, week);
  }

  async function verify(workerId: string, week: string) {
    const store = await core.load();
    const slip = core.payslipFor(store, workerId, week);
    const runId = store.paid_keys[core.paidKey(workerId, week)]?.run_id;
    const run = store.payruns.find((r) => r.id === runId);
    return {
      worker: await pay.verifyLeg(slip.signature, slip.worker.wallet, slip.usdc),
      reserve:
        run?.reserve.signature && run.totals.cis_pence > 0
          ? await pay.verifyLeg(run.reserve.signature, run.reserve.wallet, run.reserve.usdc)
          : null,
    };
  }

  async function attention() {
    const store = await core.load();
    return {
      submitted: store.entries.filter((e) => e.status === 'submitted'),
      pending: store.payruns.filter((r) => r.status === 'pending'),
      failed: store.payruns.filter((r) => r.status === 'failed' || r.status === 'partially_failed'),
      unknown: store.payruns.filter((r) => r.status === 'unknown'),
    };
  }

  async function route(req: IncomingMessage): Promise<unknown> {
    guard(req);
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname.slice(ALFRD_PREFIX.length);
    const get = req.method === 'GET';
    const post = req.method === 'POST';
    let m: RegExpExecArray | null;

    if (get && path === 'workers') return (await core.load()).workers;
    if (get && path === 'sites') return (await core.load()).sites;
    if (get && path === 'attention') return attention();
    if (path === 'entries') {
      if (post) return createEntry(await readBody(req));
      if (get) {
        const week = url.searchParams.get('period');
        const status = url.searchParams.get('status');
        if (status !== null && !ENTRY_STATUSES.includes(status as EntryStatus))
          throw badRequest('status must be submitted, approved or rejected');
        const wanted = week === null ? null : period(week);
        return (await core.load()).entries.filter(
          (e) =>
            (wanted === null || core.isoWeek(e.date) === wanted) &&
            (status === null || e.status === status),
        );
      }
    }
    if (post && (m = /^entries\/([A-Za-z0-9_-]{1,64})\/(approve|reject)$/.exec(path)))
      return decide(m[1]!, await readBody(req), m[2] === 'approve');
    if (post && path === 'payruns/preview') return preview(period((await readBody(req)).period));
    if (post && (m = /^payruns\/([A-Za-z0-9_-]{1,64})\/pay$/.exec(path)))
      return execute(m[1]!, await readBody(req));
    if (get && (m = /^payruns\/([A-Za-z0-9_-]{1,64})$/.exec(path))) return getRun(m[1]!);
    if (get && (m = /^payslips\/([A-Za-z0-9_-]{1,64})\/([0-9W-]{8})(\/verify)?$/.exec(path)))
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
