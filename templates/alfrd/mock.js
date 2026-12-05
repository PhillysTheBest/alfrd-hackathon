// MOCK API for ?mock=1. Answers the same paths and shapes as CONTRACT §9 from mock-data.js
// (the golden week, CONTRACT §5, in mock-data.js), so the screens can be built before the routes are live.
// Nothing here talks to SDP or the chain. Signatures it makes up start with "MOCK".
//
// State lives in sessionStorage so a page refresh keeps it, which mirrors the live server.
// Approval tokens are kept in memory only, never in storage.
//
// Scenarios (add &scenario=… to the URL) force the payment paths in CONTRACT §8:
//   insufficient  preview → 402 INSUFFICIENT_FUNDS
//   fail          first pay → failed (PROVIDER_ERROR); a retry with the same references succeeds
//   unknown       first pay → unknown; Check status then finds it accepted
//   partial       w_b's leg fails → partially_failed
//   reserve       the CIS reserve leg fails once → partially_failed; Retry CIS reserve (v1.2 §8 0r) succeeds

const KEY = 'alfrd-mock-state-v1';
const CIS_PCT = { gross: 0, registered: 20, unregistered: 30 };
const scenario = new URLSearchParams(location.search).get('scenario') ?? '';
const tokens = new Map(); // token → run id (memory only)

class ApiError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    Object.assign(this, { status, code, ...extra });
  }
}

async function seed() {
  const { workers, sites, entries } = await import('./mock-data.js');
  return {
    workers: structuredClone(workers),
    sites: structuredClone(sites),
    entries: structuredClone(entries),
    payruns: [],
    paid_keys: {},
    balance_pence: scenario === 'insufficient' ? 32000 : 500000,
    attempts: {},
  };
}

let state;
async function db() {
  if (!state) {
    const saved = sessionStorage.getItem(KEY);
    state = saved ? JSON.parse(saved) : await seed();
  }
  return state;
}
const save = () => sessionStorage.setItem(KEY, JSON.stringify(state));
export function resetMock() {
  sessionStorage.removeItem(KEY);
  state = undefined;
}

// ---- calc and hash, exactly as CONTRACT §3 and §4 (integers only) ----

const toMinutes = (hhmm) => {
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
};
export const usdcOf = (pence) => {
  const base = BigInt(pence) * 100n; // £1 = 0.01 test USDC
  return `${base / 1_000_000n}.${String(base % 1_000_000n).padStart(6, '0')}`;
};
export function isoWeek(date) {
  const d = new Date(date + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) + 3); // Thursday of this week
  const year = d.getUTCFullYear();
  const week = 1 + Math.floor((d - Date.UTC(year, 0, 1)) / 864e5 / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}
const byId = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

async function sha256(text) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function calc(s, period) {
  const lines = [];
  const canon = ['ALFRD-PAYRUN-v1', `period=${period}`];
  const pays = [];
  for (const w of [...s.workers].sort((a, b) => byId(a.id, b.id))) {
    const mine = s.entries
      .filter((e) => e.worker_id === w.id && e.status === 'approved' && isoWeek(e.date) === period)
      .sort((a, b) => byId(a.date, b.date) || byId(a.id, b.id));
    if (!mine.length) continue;
    const pct = CIS_PCT[w.cis_status];
    const minutes = mine.reduce((sum, e) => sum + e.minutes, 0);
    const gross =
      w.rate_type === 'hourly'
        ? Math.floor((minutes * w.rate_pence) / 60)
        : mine.length * w.rate_pence;
    const cis = Math.floor((gross * pct) / 100);
    const net = gross - cis;
    for (const e of mine)
      canon.push(
        `entry|${e.id}|${w.id}|${e.date}|${e.site_id}|${w.rate_type === 'hourly' ? e.minutes : 0}|${w.rate_type}|${w.rate_pence}|${pct}`,
      );
    pays.push(`pay|${w.id}|${gross}|${cis}|${net}`);
    lines.push({
      worker_id: w.id,
      wallet: w.wallet,
      entry_ids: mine.map((e) => e.id),
      minutes: w.rate_type === 'hourly' ? minutes : 0,
      days: mine.length,
      gross_pence: gross,
      cis_pct: pct,
      cis_pence: cis,
      net_pence: net,
      usdc: usdcOf(net),
      reference: `${w.id}-${period}`,
    });
  }
  const totals = {
    gross_pence: lines.reduce((t, l) => t + l.gross_pence, 0),
    cis_pence: lines.reduce((t, l) => t + l.cis_pence, 0),
    net_pence: lines.reduce((t, l) => t + l.net_pence, 0),
  };
  const canonical = [...canon, ...pays, `reserve|${totals.cis_pence}`].join('\n') + '\n';
  const hash = await sha256(canonical);
  return {
    period,
    lines,
    totals,
    reserve: {
      wallet: 'MOCKreserveCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC',
      usdc: usdcOf(totals.cis_pence),
      reference: `cis-${period}-${hash}`,
    },
    hash,
    canonical,
    payout_reference: `payrun-${period}`,
  };
}

// Made-up signature that still reads distinctly when shortened: MOCK…<worker or "cis">.
const fakeSig = (ref) => {
  const tail = ref.split('-')[0].replace(/[^A-Za-z0-9]/g, '');
  return 'MOCK' + 'x'.repeat(84 - tail.length) + tail;
};
const explorer = (sig) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
const runTotalPence = (run) => run.totals.net_pence + run.totals.cis_pence;
const allPaid = (s, period, workerIds) =>
  workerIds.length > 0 && workerIds.every((id) => s.paid_keys[`${id}:${period}`]);

function paidLinks(s, period) {
  return Object.entries(s.paid_keys)
    .filter(([k]) => k.endsWith(':' + period))
    .map(([k, v]) => ({
      worker_id: k.split(':')[0],
      run_id: v.run_id,
      signature: v.signature,
      explorer: explorer(v.signature),
    }));
}

// Each refresh moves a pending run one step: pending → processing → confirmed.
function advance(s, run) {
  if (run.status !== 'pending') return;
  const step = (leg) => {
    if (leg.status === 'pending') leg.status = 'processing';
    else if (leg.status === 'processing') {
      if (scenario === 'partial' && leg.worker_id === 'w_b') {
        leg.status = 'failed';
        leg.error = 'Recipient wallet has no USDC token account (mock)';
      } else if (scenario === 'reserve' && leg === run.reserve && !s.attempts[leg.reference]) {
        s.attempts[leg.reference] = 1;
        leg.status = 'failed';
        leg.error = 'SDP rejected the reserve transfer (mock)';
      } else {
        leg.status = 'confirmed';
        leg.signature = fakeSig(leg.reference);
      }
    }
  };
  run.lines.forEach(step);
  step(run.reserve);
  const legs = [...run.lines, run.reserve];
  if (legs.some((l) => l.status === 'pending' || l.status === 'processing')) return;
  if (legs.some((l) => l.status === 'failed')) {
    run.status = 'partially_failed';
  } else {
    run.status = 'paid';
    run.paid_at = new Date().toISOString();
  }
  for (const l of run.lines)
    if (l.status === 'confirmed')
      s.paid_keys[`${l.worker_id}:${run.period}`] = { run_id: run.id, signature: l.signature };
}

// ---- routes ----

export async function mockApi(method, path, body) {
  await new Promise((r) => setTimeout(r, 250)); // feel like a network
  const s = await db();
  const url = new URL(path, location.origin);
  const p = url.pathname.replace(/^\/api\/alfrd/, '');
  let m;

  if (method === 'GET' && p === '/workers') return s.workers;
  if (method === 'GET' && p === '/sites') return s.sites;

  if (method === 'GET' && p === '/entries') {
    const period = url.searchParams.get('period');
    const status = url.searchParams.get('status');
    return s.entries.filter(
      (e) => (!period || isoWeek(e.date) === period) && (!status || e.status === status),
    );
  }

  if (method === 'POST' && p === '/entries') {
    const { worker_id, date, site_id, task, time_in, time_out, break_minutes } = body;
    const minutes = toMinutes(time_out) - toMinutes(time_in) - Number(break_minutes);
    if (!(minutes > 0) || !Number.isInteger(Number(break_minutes)) || break_minutes < 0)
      throw new ApiError(400, 'BAD_TIME', 'Time out must be after time in, minus the break.');
    if (s.entries.some((e) => e.worker_id === worker_id && e.date === date))
      throw new ApiError(409, 'DUPLICATE_DAY', `Hours for ${date} are already logged.`);
    const n = s.entries.filter((e) => e.worker_id === worker_id).length + 1;
    const entry = {
      id: `e_${worker_id.slice(2)}_${n}`,
      worker_id,
      date,
      site_id,
      task,
      time_in,
      time_out,
      break_minutes: Number(break_minutes),
      minutes,
      status: 'submitted',
    };
    s.entries.push(entry);
    save();
    return entry;
  }

  if (method === 'POST' && (m = /^\/entries\/([^/]+)\/(approve|reject)$/.exec(p))) {
    const entry = s.entries.find((e) => e.id === m[1]);
    if (!entry) throw new ApiError(404, 'NOT_FOUND', 'No such entry.');
    if (entry.status !== 'submitted')
      throw new ApiError(409, 'NOT_SUBMITTED', `This entry is already ${entry.status}.`);
    if (s.paid_keys[`${entry.worker_id}:${isoWeek(entry.date)}`])
      throw new ApiError(409, 'ALREADY_PAID', 'This week is already paid and closed.');
    entry.status = m[2] === 'approve' ? 'approved' : 'rejected';
    entry.decided_by = body.manager;
    entry.decided_at = new Date().toISOString();
    if (m[2] === 'reject') entry.reject_reason = body.reason;
    save();
    return entry;
  }

  if (method === 'GET' && p === '/attention') {
    s.payruns.forEach((r) => advance(s, r));
    save();
    const latest = latestRuns(s);
    return {
      submitted: s.entries.filter((e) => e.status === 'submitted'),
      pending: latest.filter((r) => r.status === 'pending'),
      failed: latest.filter((r) => r.status === 'failed' || r.status === 'partially_failed'),
      unknown: latest.filter((r) => r.status === 'unknown'),
    };
  }

  if (method === 'POST' && p === '/payruns/preview') {
    const period = body.period;
    const calcd = await calc(s, period);
    if (!calcd.lines.length)
      throw new ApiError(400, 'NOTHING_APPROVED', `No approved hours in ${period} yet.`);
    const existing = s.payruns.findLast((r) => r.period === period);
    // v1.2 §8 0r: workers all paid, only the reserve failed → reserve-only retry, same run and refs.
    if (reserveOnly(existing)) {
      const k = crypto.randomUUID().slice(0, 8);
      const t = { payoutToken: '', reserveToken: `mock-${existing.id}-${k}-r` };
      tokens.set(t.reserveToken, existing.id);
      return { run: existing, tokens: t, balance: usdcOf(s.balance_pence) };
    }
    if (['pending', 'unknown', 'partially_failed'].includes(existing?.status))
      throw new ApiError(409, 'RUN_IN_PROGRESS', `${period} already has a pay run in progress.`, {
        run: existing,
      });
    if (
      allPaid(
        s,
        period,
        calcd.lines.map((l) => l.worker_id),
      )
    )
      throw new ApiError(409, 'ALREADY_PAID', `${period} is already paid.`, {
        paid: paidLinks(s, period),
      });
    const total = runTotalPence(calcd);
    if (s.balance_pence < total)
      throw new ApiError(
        402,
        'INSUFFICIENT_FUNDS',
        `Employer wallet has ${usdcOf(s.balance_pence).slice(0, -4)} test USDC, run needs ${usdcOf(total).slice(0, -4)}.`,
      );
    const { canonical, ...rest } = calcd; // eslint-disable-line no-unused-vars
    // v1.1: a draft or failed run is previewed again under the same run id and references.
    const reuse = existing && ['draft', 'failed'].includes(existing.status) ? existing : null;
    const n = s.payruns.filter((r) => r.period === period).length + 1;
    const run = {
      id: reuse?.id ?? `run_${period}_${n}`,
      status: 'draft',
      ...rest,
      created_at: reuse?.created_at ?? new Date().toISOString(),
    };
    if (reuse) s.payruns[s.payruns.indexOf(reuse)] = run;
    else s.payruns.push(run);
    save();
    const k = crypto.randomUUID().slice(0, 8);
    const t = { payoutToken: `mock-${run.id}-${k}-p`, reserveToken: `mock-${run.id}-${k}-r` };
    tokens.set(t.payoutToken, run.id);
    return { run, tokens: t, balance: usdcOf(s.balance_pence) };
  }

  if (method === 'POST' && (m = /^\/payruns\/([^/]+)\/pay$/.exec(p))) {
    const run = s.payruns.find((r) => r.id === m[1]);
    if (!run) throw new ApiError(404, 'NOT_FOUND', 'No such pay run.');
    if (body.tokens?.payoutToken === '') {
      if (!reserveOnly(run) || tokens.get(body.tokens.reserveToken) !== run.id)
        throw new ApiError(400, 'BAD_TOKEN', 'This approval was already used or has expired.');
      tokens.delete(body.tokens.reserveToken);
      run.status = 'pending';
      run.reserve.status = 'pending';
      delete run.reserve.error;
      delete run.error;
      save();
      return run;
    }
    if (run.status === 'failed')
      throw new ApiError(409, 'NOT_PREVIEWED', 'Preview this week again before paying.');
    if (['pending', 'unknown', 'partially_failed'].includes(run.status))
      throw new ApiError(409, 'RUN_IN_PROGRESS', 'This pay run is already in progress.', { run });
    if (tokens.get(body.tokens?.payoutToken) !== run.id || run.status !== 'draft')
      throw new ApiError(400, 'BAD_TOKEN', 'This approval was already used or has expired.');
    tokens.delete(body.tokens.payoutToken);
    if (
      allPaid(
        s,
        run.period,
        run.lines.map((l) => l.worker_id),
      )
    )
      throw new ApiError(409, 'ALREADY_PAID', `${run.period} is already paid.`, {
        paid: paidLinks(s, run.period),
      });
    const attempt = (s.attempts[run.payout_reference] ?? 0) + 1;
    s.attempts[run.payout_reference] = attempt;
    if (scenario === 'fail' && attempt === 1) {
      run.status = 'failed';
      run.error = {
        code: 'PROVIDER_ERROR',
        message: 'SDP declined the batch (mock provider error). Nothing was sent.',
      };
    } else if (scenario === 'unknown' && attempt === 1) {
      run.status = 'unknown';
      run.error = {
        code: 'OUTCOME_UNKNOWN',
        message: 'The request to SDP timed out before it answered (mock).',
      };
    } else {
      run.status = 'pending';
      run.batch_id = `MOCK-batch-${run.period}`;
      run.lines.forEach((l) => (l.status = 'pending'));
      run.reserve.status = 'pending';
    }
    save();
    return run;
  }

  if (method === 'GET' && (m = /^\/payruns\/([^/]+)$/.exec(p))) {
    const run = s.payruns.find((r) => r.id === m[1]);
    if (!run) throw new ApiError(404, 'NOT_FOUND', 'No such pay run.');
    if (run.status === 'unknown' && !run.mock_seen) {
      run.mock_seen = true; // the first read after pay still doesn't know
    } else if (run.status === 'unknown') {
      // "Check status" finds that SDP did accept it.
      delete run.mock_seen;
      run.status = 'pending';
      delete run.error;
      run.batch_id = `MOCK-batch-${run.period}`;
      run.lines.forEach((l) => (l.status = 'pending'));
      run.reserve.status = 'pending';
    } else advance(s, run);
    save();
    return run;
  }

  if (method === 'GET' && (m = /^\/payslips\/([^/]+)\/([^/]+)(\/verify)?$/.exec(p))) {
    const [, workerId, period, verify] = m;
    const key = s.paid_keys[`${workerId}:${period}`];
    if (!key) throw new ApiError(404, 'NOT_FOUND', `No payment yet for ${workerId} in ${period}.`);
    const run = s.payruns.find((r) => r.id === key.run_id);
    const line = run.lines.find((l) => l.worker_id === workerId);
    if (verify)
      return {
        worker: {
          matchesExpected: true,
          rejections: [],
          explorer: explorer(line.signature),
        },
        reserve: {
          matchesExpected: true,
          rejections: [],
          explorer: explorer(run.reserve.signature),
        },
      };
    const w = s.workers.find((x) => x.id === workerId);
    const site = (id) => s.sites.find((x) => x.id === id)?.name ?? id;
    const { canonical } = await calc(s, run.period); // the mock never edits a paid week
    return {
      worker: w,
      period,
      days: s.entries
        .filter((e) => e.worker_id === workerId && isoWeek(e.date) === period)
        .sort((a, b) => byId(a.date, b.date))
        .map((e) => ({
          date: e.date,
          site: site(e.site_id),
          task: e.task,
          time_in: e.time_in,
          time_out: e.time_out,
          minutes: e.minutes,
          status: e.status,
          ...(e.reject_reason ? { reject_reason: e.reject_reason } : {}),
        })),
      gross_pence: line.gross_pence,
      cis_pct: line.cis_pct,
      cis_pence: line.cis_pence,
      net_pence: line.net_pence,
      usdc: line.usdc,
      status: line.status,
      signature: line.signature,
      explorer: explorer(line.signature),
      hash: run.hash,
      canonical,
      reserve_signature: run.reserve.signature,
      reserve_explorer: explorer(run.reserve.signature),
    };
  }

  throw new ApiError(404, 'NOT_FOUND', `Mock has no route for ${method} ${p}.`);
}

function reserveOnly(run) {
  return (
    run?.status === 'partially_failed' &&
    run.reserve.status === 'failed' &&
    run.lines.every((l) => l.status === 'confirmed' || l.status === 'finalized')
  );
}

function latestRuns(s) {
  const latest = new Map();
  for (const r of s.payruns) latest.set(r.period, r);
  return [...latest.values()];
}
