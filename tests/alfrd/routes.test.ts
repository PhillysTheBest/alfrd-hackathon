// Route tests with a fake app/core and the MOCK app/pay. Nothing here calls SDP or Solana.
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { formatUnits } from '../../src/payments/values.ts';
import type { PayRun, Payslip, Store, TimeEntry } from '../../app/contract-types.ts';
import { createMockPay, type MockPay, type MockPayOptions } from '../../app/mock-pay.ts';
import { createAlfrdRoutes, type Core } from '../../app/routes.ts';

const W49 = '2026-W49';
const RESERVE = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';

function codeError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

function isoWeek(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3);
  const year = d.getUTCFullYear();
  const week = 1 + Math.round((d.getTime() - Date.UTC(year, 0, 4)) / 604_800_000);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

// A small stand-in for app/core: §3 amounts, and a hash that changes when the paid hours do.
function fakeCore(initial: Store): Core & { store(): Store } {
  let saved = structuredClone(initial);
  const core: Core & { store(): Store } = {
    store: () => saved,
    load: () => structuredClone(saved),
    save: (s) => {
      saved = structuredClone(s);
    },
    minutesWorked(timeIn, timeOut, breakMinutes) {
      const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
      const worked = mins(timeOut) - mins(timeIn) - breakMinutes;
      if (worked <= 0) throw codeError('BAD_TIME', 'time_out must be after time_in plus the break');
      return worked;
    },
    isoWeek,
    paidKey: (workerId, period) => `${workerId}:${period}`,
    decideEntry(store, id, decision, manager, now) {
      const e = store.entries.find((x) => x.id === id);
      if (!e) throw codeError('NOT_FOUND', `No entry ${id}`);
      if (Object.keys(store.paid_keys).some((k) => k.endsWith(`:${isoWeek(e.date)}`)))
        throw codeError('ALREADY_PAID', `Week ${isoWeek(e.date)} is already paid`);
      if (e.status !== 'submitted') throw codeError('NOT_SUBMITTED', `Entry ${id} is ${e.status}`);
      e.status = decision.status;
      e.decided_by = manager;
      e.decided_at = now.toISOString();
      if (decision.status === 'rejected') e.reject_reason = decision.reason;
      return e;
    },
    calcPayRun(store, period, reserveWallet) {
      const lines = store.workers.flatMap((w) => {
        const entries = store.entries.filter(
          (e) => e.worker_id === w.id && e.status === 'approved' && isoWeek(e.date) === period,
        );
        if (entries.length === 0) return [];
        const minutes = entries.reduce((sum, e) => sum + e.minutes, 0);
        const gross =
          w.rate_type === 'hourly'
            ? Math.floor((minutes * w.rate_pence) / 60)
            : entries.length * w.rate_pence;
        const pct = ({ gross: 0, registered: 20, unregistered: 30 } as const)[w.cis_status];
        const cis = Math.floor((gross * pct) / 100);
        return [
          {
            worker_id: w.id,
            wallet: w.wallet,
            entry_ids: entries.map((e) => e.id),
            minutes: w.rate_type === 'hourly' ? minutes : 0,
            days: entries.length,
            gross_pence: gross,
            cis_pct: pct,
            cis_pence: cis,
            net_pence: gross - cis,
            usdc: formatUnits(BigInt(gross - cis) * 100n),
            reference: `${w.id}-${period}`,
          },
        ];
      });
      if (lines.length === 0) throw codeError('NOTHING_APPROVED', `No approved hours in ${period}`);
      const sum = (k: 'gross_pence' | 'cis_pence' | 'net_pence') =>
        lines.reduce((s, l) => s + l[k], 0);
      const hash = createHash('sha256').update(JSON.stringify(lines)).digest('hex');
      return {
        period,
        lines,
        totals: {
          gross_pence: sum('gross_pence'),
          cis_pence: sum('cis_pence'),
          net_pence: sum('net_pence'),
        },
        reserve: {
          wallet: reserveWallet,
          usdc: formatUnits(BigInt(sum('cis_pence')) * 100n),
          reference: `cis-${period}-${hash}`,
        },
        hash,
        payout_reference: `payrun-${period}`,
      };
    },
    payslipFor(store, workerId, period) {
      const paid = store.paid_keys[`${workerId}:${period}`];
      const run = store.payruns.find((r) => r.id === paid?.run_id);
      const line = run?.lines.find((l) => l.worker_id === workerId);
      const worker = store.workers.find((w) => w.id === workerId);
      if (!paid || !run || !line || !worker || !line.status)
        throw codeError('NOT_PAID', `${workerId} has no confirmed payment for ${period}`);
      const slip: Payslip = {
        worker,
        period,
        days: [],
        gross_pence: line.gross_pence,
        cis_pct: line.cis_pct,
        cis_pence: line.cis_pence,
        net_pence: line.net_pence,
        usdc: line.usdc,
        status: line.status,
        signature: paid.signature,
        explorer: '',
        hash: run.hash,
        canonical: '',
        reserve_signature: run.reserve.signature ?? '',
        reserve_explorer: '',
      };
      return slip;
    },
  };
  return core;
}

function entry(id: string, worker: string, date: string, timeIn: string, timeOut: string) {
  const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  return {
    id,
    worker_id: worker,
    date,
    site_id: 'site_leeds_01',
    task: 'Blockwork, plot 14',
    time_in: timeIn,
    time_out: timeOut,
    break_minutes: 30,
    minutes: mins(timeOut) - mins(timeIn) - 30,
    status: 'submitted',
  } satisfies TimeEntry;
}

// CONTRACT §5, every entry still submitted.
function goldenStore(): Store {
  return {
    workers: [
      {
        id: 'w_a',
        name: 'Worker A',
        wallet: 'So11111111111111111111111111111111111111112',
        rate_type: 'hourly',
        rate_pence: 2200,
        cis_status: 'registered',
      },
      {
        id: 'w_b',
        name: 'Worker B',
        wallet: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
        rate_type: 'day',
        rate_pence: 18000,
        cis_status: 'gross',
      },
    ],
    sites: [{ id: 'site_leeds_01', name: 'Leeds, plot 14' }],
    entries: [
      entry('e_a_1', 'w_a', '2026-11-30', '07:30', '16:00'),
      entry('e_a_2', 'w_a', '2026-12-01', '07:30', '16:30'),
      entry('e_a_3', 'w_a', '2026-12-02', '07:30', '16:00'),
      entry('e_a_4', 'w_a', '2026-12-03', '08:00', '16:00'),
      entry('e_a_5', 'w_a', '2026-12-04', '07:30', '15:30'),
      entry('e_b_1', 'w_b', '2026-11-30', '08:00', '16:00'),
      entry('e_b_2', 'w_b', '2026-12-01', '08:00', '16:00'),
      entry('e_b_3', 'w_b', '2026-12-02', '08:00', '16:00'),
      entry('e_b_4', 'w_b', '2026-12-03', '08:00', '16:00'),
      entry('e_b_5', 'w_b', '2026-12-04', '08:00', '16:00'),
    ],
    payruns: [],
    paid_keys: {},
  };
}

let server: Server;
let base = '';
let core: ReturnType<typeof fakeCore>;
let pay: MockPay;
let handler: ReturnType<typeof createAlfrdRoutes>;

function setup(options: MockPayOptions = {}, reserveWallet = RESERVE): void {
  core = fakeCore(goldenStore());
  pay = createMockPay(options);
  handler = createAlfrdRoutes({
    core,
    pay,
    reserveWallet,
    now: () => Date.parse('2026-12-05T12:00:00Z'),
  });
}

async function api(method: 'GET' | 'POST', path: string, body?: unknown) {
  const res = await fetch(`${base}/api/alfrd/${path}`, {
    method,
    headers: method === 'POST' ? { Origin: base, 'Content-Type': 'application/json' } : {},
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: (await res.json()) as any };
}

async function decideGolden(): Promise<void> {
  for (const e of goldenStore().entries) {
    const res =
      e.id === 'e_b_4'
        ? await api('POST', `entries/${e.id}/reject`, {
            manager: 'Site Manager',
            reason: 'not on site',
          })
        : await api('POST', `entries/${e.id}/approve`, { manager: 'Site Manager' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
  }
}

async function previewAndPay(): Promise<PayRun> {
  const preview = await api('POST', 'payruns/preview', { period: W49 });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  const paid = await api('POST', `payruns/${preview.body.run.id}/pay`, {
    tokens: preview.body.tokens,
  });
  assert.equal(paid.status, 200, JSON.stringify(paid.body));
  return paid.body;
}

before(async () => {
  server = createServer((req, res) => void handler(req, res));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => new Promise<void>((resolve) => server.close(() => resolve())));
beforeEach(() => setup());

describe('workers, sites and entries', () => {
  test('lists workers and sites from the store', async () => {
    assert.deepEqual(
      (await api('GET', 'workers')).body.map((w: { id: string }) => w.id),
      ['w_a', 'w_b'],
    );
    assert.equal((await api('GET', 'sites')).body[0].id, 'site_leeds_01');
  });

  test('a new entry is saved as submitted with core-computed minutes', async () => {
    const res = await api('POST', 'entries', {
      worker_id: 'w_a',
      date: '2026-12-07',
      site_id: 'site_leeds_01',
      task: 'Scaffold strike',
      time_in: '07:30',
      time_out: '16:00',
      break_minutes: 30,
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'submitted');
    assert.equal(res.body.minutes, 480);
    assert.equal(res.body.id, 'e_a_6');
    assert.ok(core.store().entries.some((e) => e.id === 'e_a_6'));
  });

  test('bad times, duplicate days and bad bodies are refused', async () => {
    const body = {
      worker_id: 'w_a',
      date: '2026-12-07',
      site_id: 'site_leeds_01',
      task: 'Scaffold strike',
      time_in: '16:00',
      time_out: '07:30',
      break_minutes: 30,
    };
    const bad = await api('POST', 'entries', body);
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error.code, 'BAD_TIME');
    const dup = await api('POST', 'entries', {
      ...body,
      date: '2026-11-30',
      time_in: '07:00',
      time_out: '15:00',
    });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error.code, 'DUPLICATE_DAY');
    const missing = await api('POST', 'entries', { worker_id: 'w_a' });
    assert.equal(missing.status, 400);
    assert.equal(missing.body.error.code, 'BAD_REQUEST');
    const unknown = await api('POST', 'entries', {
      ...body,
      worker_id: 'w_zz',
      time_in: '07:00',
      time_out: '15:00',
    });
    assert.equal(unknown.body.error.code, 'BAD_REQUEST');
  });

  test('a POST from another origin is refused', async () => {
    const res = await fetch(`${base}/api/alfrd/entries/e_a_1/approve`, {
      method: 'POST',
      headers: { Origin: 'http://evil.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({ manager: 'x' }),
    });
    assert.equal(res.status, 403);
    assert.equal(core.store().entries[0]!.status, 'submitted');
  });

  test('approve and reject record who decided, once', async () => {
    const ok = await api('POST', 'entries/e_a_1/approve', { manager: 'Site Manager' });
    assert.equal(ok.body.status, 'approved');
    assert.equal(ok.body.decided_by, 'Site Manager');
    assert.equal(ok.body.decided_at, '2026-12-05T12:00:00.000Z');
    const again = await api('POST', 'entries/e_a_1/reject', {
      manager: 'Site Manager',
      reason: 'x',
    });
    assert.equal(again.status, 409);
    assert.equal(again.body.error.code, 'NOT_SUBMITTED');
    const noReason = await api('POST', 'entries/e_b_4/reject', { manager: 'Site Manager' });
    assert.equal(noReason.status, 400);
    const rejected = await api('POST', 'entries/e_b_4/reject', {
      manager: 'Site Manager',
      reason: 'not on site',
    });
    assert.equal(rejected.body.reject_reason, 'not on site');
    assert.equal((await api('POST', 'entries/nope/approve', { manager: 'x' })).status, 404);
  });

  test('entries filter by period and status', async () => {
    await api('POST', 'entries/e_a_1/approve', { manager: 'Site Manager' });
    const submitted = await api('GET', `entries?period=${W49}&status=submitted`);
    assert.equal(submitted.body.length, 9);
    assert.equal((await api('GET', 'entries?period=2026-W50')).body.length, 0);
    assert.equal((await api('GET', 'entries?status=paid')).status, 400);
  });
});

describe('pay runs (CONTRACT §8)', () => {
  test('preview sends nothing and returns the golden amounts', async () => {
    await decideGolden();
    const res = await api('POST', 'payruns/preview', { period: W49 });
    assert.equal(res.status, 200);
    const run = res.body.run as PayRun;
    assert.equal(run.status, 'draft');
    assert.equal(run.id, 'run_2026-W49_1');
    assert.deepEqual(
      run.lines.map((l) => [l.worker_id, l.net_pence, l.usdc, l.reference]),
      [
        ['w_a', 69520, '6.952000', 'w_a-2026-W49'],
        ['w_b', 72000, '7.200000', 'w_b-2026-W49'],
      ],
    );
    assert.equal(run.reserve.usdc, '1.738000');
    assert.deepEqual(res.body.tokens, {
      payoutToken: 'MOCK-payout-1',
      reserveToken: 'MOCK-reserve-1',
    });
    assert.equal(pay.calls.execute.length, 0);
    assert.equal(core.store().payruns[0]!.status, 'draft');
  });

  test('preview then pay then confirm, and a repeat is refused with the original links', async () => {
    await decideGolden();
    const sent = await previewAndPay();
    assert.equal(sent.status, 'pending');
    assert.equal(core.store().payruns[0]!.status, 'pending');

    const done = await api('GET', `payruns/${sent.id}`);
    assert.equal(done.body.status, 'paid');
    assert.deepEqual(Object.keys(core.store().paid_keys).sort(), ['w_a:2026-W49', 'w_b:2026-W49']);

    const slip = await api('GET', `payslips/w_a/${W49}`);
    assert.equal(slip.status, 200);
    assert.equal(slip.body.usdc, '6.952000');
    const verify = await api('GET', `payslips/w_a/${W49}/verify`);
    assert.equal(verify.body.worker.matchesExpected, true);
    assert.ok(verify.body.reserve);

    const repeat = await api('POST', 'payruns/preview', { period: W49 });
    assert.equal(repeat.status, 409);
    assert.equal(repeat.body.error.code, 'ALREADY_PAID');
    assert.equal(repeat.body.paid.length, 2);
    assert.match(
      repeat.body.paid[0].explorer,
      /^https:\/\/explorer\.solana\.com\/tx\/.+cluster=devnet$/,
    );

    const payAgain = await api('POST', `payruns/${sent.id}/pay`, {
      tokens: { payoutToken: 'MOCK-payout-1', reserveToken: 'MOCK-reserve-1' },
    });
    assert.equal(payAgain.status, 409);
    assert.equal(payAgain.body.error.code, 'ALREADY_PAID');

    const lateApprove = await api('POST', 'entries', {
      worker_id: 'w_b',
      date: '2026-12-03',
      site_id: 'site_leeds_01',
      task: 'x',
      time_in: '08:00',
      time_out: '16:00',
      break_minutes: 30,
    });
    const closed = await api('POST', `entries/${lateApprove.body.id}/approve`, { manager: 'x' });
    assert.equal(closed.status, 409);
    assert.equal(closed.body.error.code, 'ALREADY_PAID');

    assert.equal(pay.calls.execute.length, 1);
    assert.ok(!JSON.stringify(core.store()).includes('MOCK-payout'), 'tokens are never stored');
  });

  test('an unknown outcome is shown as unknown, with no way to send again', async () => {
    setup({ execute: ['OUTCOME_UNKNOWN'] });
    await decideGolden();
    const sent = await previewAndPay();
    assert.equal(sent.status, 'unknown');
    assert.equal(sent.error?.code, 'OUTCOME_UNKNOWN');

    const check = await api('GET', `payruns/${sent.id}`);
    assert.equal(check.body.status, 'unknown');
    assert.equal(pay.calls.refresh, 1);

    const preview = await api('POST', 'payruns/preview', { period: W49 });
    assert.equal(preview.status, 409);
    assert.equal(preview.body.error.code, 'RUN_IN_PROGRESS');
    const payAgain = await api('POST', `payruns/${sent.id}/pay`, {
      tokens: { payoutToken: 'MOCK-payout-1', reserveToken: 'MOCK-reserve-1' },
    });
    assert.equal(payAgain.body.error.code, 'RUN_IN_PROGRESS');

    assert.deepEqual(
      (await api('GET', 'attention')).body.unknown.map((r: PayRun) => r.id),
      [sent.id],
    );
    assert.equal(pay.calls.execute.length, 1);
  });

  test('a provider error can be retried with the same run and references', async () => {
    setup({ execute: ['PROVIDER_ERROR'] });
    await decideGolden();
    const failed = await previewAndPay();
    assert.equal(failed.status, 'failed');
    assert.equal(failed.error?.code, 'PROVIDER_ERROR');
    assert.equal((await api('GET', 'attention')).body.failed.length, 1);

    const retry = await previewAndPay();
    assert.equal(retry.status, 'pending');
    assert.equal(retry.id, failed.id);
    assert.equal(retry.payout_reference, failed.payout_reference);
    assert.equal(retry.reserve.reference, failed.reserve.reference);
    assert.deepEqual(
      retry.lines.map((l) => l.reference),
      failed.lines.map((l) => l.reference),
    );
    assert.equal(pay.calls.execute.length, 2);
    assert.equal(core.store().payruns.length, 1);
  });

  test('hours changed after the preview are refused before anything is sent', async () => {
    await decideGolden();
    const preview = await api('POST', 'payruns/preview', { period: W49 });
    await api('POST', 'entries', {
      worker_id: 'w_b',
      date: '2026-12-03',
      site_id: 'site_leeds_01',
      task: 'x',
      time_in: '08:00',
      time_out: '16:00',
      break_minutes: 30,
    });
    await api('POST', 'entries/e_b_6/approve', { manager: 'Site Manager' });
    const res = await api('POST', `payruns/${preview.body.run.id}/pay`, {
      tokens: preview.body.tokens,
    });
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'TERMS_CHANGED');
    assert.equal(pay.calls.execute.length, 0);
  });

  test('kit-level refusals map to their HTTP status and leave the draft payable', async () => {
    setup({ execute: ['TERMS_CHANGED'] });
    await decideGolden();
    const preview = await api('POST', 'payruns/preview', { period: W49 });
    const res = await api('POST', `payruns/${preview.body.run.id}/pay`, {
      tokens: preview.body.tokens,
    });
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'TERMS_CHANGED');
    assert.equal(core.store().payruns[0]!.status, 'draft');
  });

  test('a failed leg makes the run partially failed and only settled workers count as paid', async () => {
    setup({ failWorkers: ['w_b'] });
    await decideGolden();
    const sent = await previewAndPay();
    const check = await api('GET', `payruns/${sent.id}`);
    assert.equal(check.body.status, 'partially_failed');
    assert.equal(check.body.lines[1].error, 'MOCK: recipient failed');
    assert.deepEqual(Object.keys(core.store().paid_keys), ['w_a:2026-W49']);
    assert.equal((await api('GET', `payslips/w_b/${W49}`)).status, 404);
  });

  test('preview errors: nothing approved, short of funds, no reserve wallet', async () => {
    const empty = await api('POST', 'payruns/preview', { period: W49 });
    assert.equal(empty.status, 400);
    assert.equal(empty.body.error.code, 'NOTHING_APPROVED');

    setup({ balance: '10.000000' });
    await decideGolden();
    const poor = await api('POST', 'payruns/preview', { period: W49 });
    assert.equal(poor.status, 402);
    assert.equal(poor.body.error.code, 'INSUFFICIENT_FUNDS');
    assert.equal(core.store().payruns.length, 0);

    setup({}, '');
    const unset = await api('POST', 'payruns/preview', { period: W49 });
    assert.equal(unset.status, 503);
    assert.equal(unset.body.error.code, 'NOT_CONFIGURED');

    assert.equal((await api('POST', 'payruns/preview', { period: '2026-49' })).status, 400);
  });

  test('unknown runs, payslips and paths are 404', async () => {
    assert.equal((await api('GET', 'payruns/run_nope')).status, 404);
    assert.equal((await api('GET', `payslips/w_a/${W49}`)).status, 404);
    const res = await api('GET', 'nope');
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, 'NOT_FOUND');
  });
});
