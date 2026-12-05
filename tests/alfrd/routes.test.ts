// Route tests with the real app/core, an in-memory store and the MOCK app/pay. Nothing here
// touches data/, SDP or Solana.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { PayRun, Store, TimeEntry } from '../../app/core/types.ts';
import {
  createMockPay,
  MockPayError,
  type MockPay,
  type MockPayOptions,
} from '../../app/mock-pay.ts';
import type { ExtrasStore } from '../../app/extras.ts';
import { createAlfrdRoutes, type StoreIO } from '../../app/routes.ts';

const W49 = '2026-W49';
const GOLDEN_HASH = '1ae16ddf8df1d02a54d948544711b894c5fc3866deb4b8046582e56f35ace543';
const RESERVE = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';

function memoryStore(initial: Store): StoreIO & { saved(): Store } {
  let saved = structuredClone(initial);
  return {
    saved: () => saved,
    load: () => structuredClone(saved),
    save: (s) => {
      saved = structuredClone(s);
    },
  };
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
let mem: ReturnType<typeof memoryStore>;
let pay: MockPay;
let handler: ReturnType<typeof createAlfrdRoutes>;

function setup(options: MockPayOptions = {}, reserveWallet = RESERVE): void {
  mem = memoryStore(goldenStore());
  pay = createMockPay(options);
  handler = createAlfrdRoutes({
    store: mem,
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
    assert.ok(mem.saved().entries.some((e) => e.id === 'e_a_6'));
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
    assert.equal(unknown.body.error.code, 'NOT_FOUND');
  });

  test('a POST from another origin is refused', async () => {
    const res = await fetch(`${base}/api/alfrd/entries/e_a_1/approve`, {
      method: 'POST',
      headers: { Origin: 'http://evil.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({ manager: 'x' }),
    });
    assert.equal(res.status, 403);
    assert.equal(mem.saved().entries[0]!.status, 'submitted');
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
    assert.equal(run.hash, GOLDEN_HASH);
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
    assert.equal(mem.saved().payruns[0]!.status, 'draft');
  });

  test('preview then pay then confirm, and a repeat is refused with the original links', async () => {
    await decideGolden();
    const sent = await previewAndPay();
    assert.equal(sent.status, 'pending');
    assert.equal(mem.saved().payruns[0]!.status, 'pending');

    const done = await api('GET', `payruns/${sent.id}`);
    assert.equal(done.body.status, 'paid');
    assert.deepEqual(Object.keys(mem.saved().paid_keys).sort(), ['w_a:2026-W49', 'w_b:2026-W49']);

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
    assert.deepEqual(
      closed.body.paid.map((p: { worker_id: string }) => p.worker_id),
      ['w_a', 'w_b'],
    );

    assert.equal(pay.calls.execute.length, 1);
    assert.ok(!JSON.stringify(mem.saved()).includes('MOCK-payout'), 'tokens are never stored');
  });

  test('an unknown outcome is shown as unknown, with no way to send again', async () => {
    setup({ execute: ['OUTCOME_UNKNOWN'] });
    await decideGolden();
    const sent = await previewAndPay();
    assert.equal(sent.status, 'unknown');
    assert.equal(sent.error?.code, 'OUTCOME_UNKNOWN');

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

  test('an unknown outcome settles on Check status once the provider has the batch', async () => {
    setup({ execute: ['OUTCOME_UNKNOWN'] });
    await decideGolden();
    const sent = await previewAndPay();
    assert.equal(sent.status, 'unknown');

    const check = await api('GET', `payruns/${sent.id}`);
    assert.equal(check.body.status, 'paid');
    assert.equal(pay.calls.refresh, 1);
    assert.equal(pay.calls.execute.length, 1);
    assert.deepEqual(Object.keys(mem.saved().paid_keys).sort(), ['w_a:2026-W49', 'w_b:2026-W49']);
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
    assert.equal(mem.saved().payruns.length, 1);
  });

  // Audit fix 3: the kit keeps the refused payout intent payrun-<period> with its terms, so if the
  // hours or expenses changed after a refusal, every retry would be TERMS_CHANGED for good.
  test('after a refused payout, hours and expenses of that week are frozen until the retry', async () => {
    setup({ execute: ['PROVIDER_ERROR'] });
    const job = await api('POST', 'jobs', {
      site_id: 'site_leeds_01',
      client: 'Leeds Homes Ltd',
      contract_pence: 100_000,
    });
    const expenses: string[] = [];
    for (const n of [1, 2]) {
      const x = await api('POST', 'expenses', {
        worker_id: 'w_a',
        job_id: job.body.id,
        date: '2026-12-02',
        amount_pence: 100 * n,
        what: 'Fuel',
      });
      expenses.push(x.body.id);
    }
    const late = await api('POST', 'entries', {
      worker_id: 'w_b',
      date: '2026-12-05',
      site_id: 'site_leeds_01',
      task: 'Saturday',
      time_in: '08:00',
      time_out: '16:00',
      break_minutes: 30,
    });
    assert.equal(late.status, 200, JSON.stringify(late.body));
    await decideGolden();
    const failed = await previewAndPay();
    assert.equal(failed.status, 'failed');

    const refusedAll = async (status: string) => {
      for (const [path, body] of [
        [`entries/${late.body.id}/approve`, { manager: 'M' }],
        [`entries/${late.body.id}/reject`, { manager: 'M', reason: 'no' }],
        [`expenses/${expenses[0]}/approve`, { manager: 'M' }],
        [`expenses/${expenses[1]}/reject`, { manager: 'M', reason: 'no' }],
      ] as const) {
        const res = await api('POST', path, body);
        assert.equal(res.status, 409, `${status} ${path}`);
        assert.equal(res.body.error.code, 'RUN_IN_PROGRESS');
        assert.match(res.body.error.message, /Retry the failed run first/);
        assert.equal(res.body.run.id, failed.id);
        assert.equal(res.body.run.status, status);
      }
      const saved = mem.saved();
      assert.equal(saved.entries.find((e) => e.id === late.body.id)!.status, 'submitted');
      assert.ok(saved.expenses!.every((x) => x.status === 'submitted'));
    };
    await refusedAll('failed');
    // Previewing the retry makes it a draft again, but nothing may change before it is paid.
    const preview = await api('POST', 'payruns/preview', { period: W49 });
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.run.hash, failed.hash);
    assert.equal(preview.body.run.error.code, 'PROVIDER_ERROR', 'the refusal stays on the draft');
    await refusedAll('draft');
    const retry = await api('POST', `payruns/${failed.id}/pay`, { tokens: preview.body.tokens });
    assert.equal(retry.status, 200, JSON.stringify(retry.body));
    assert.equal(retry.body.status, 'pending');
    assert.equal(retry.body.payout_reference, failed.payout_reference);
    assert.equal(retry.body.error, undefined);
    assert.equal(pay.calls.execute.length, 2);
  });

  test('a draft that was never sent does not freeze the week', async () => {
    await decideGolden();
    await api('POST', 'payruns/preview', { period: W49 });
    await api('POST', 'entries', {
      worker_id: 'w_b',
      date: '2026-12-05',
      site_id: 'site_leeds_01',
      task: 'Saturday',
      time_in: '08:00',
      time_out: '16:00',
      break_minutes: 30,
    });
    const res = await api('POST', 'entries/e_b_6/approve', { manager: 'M' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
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
    assert.equal(mem.saved().payruns[0]!.status, 'draft');
  });

  test('a failed leg makes the run partially failed and only settled workers count as paid', async () => {
    setup({ failWorkers: ['w_b'] });
    await decideGolden();
    const sent = await previewAndPay();
    const check = await api('GET', `payruns/${sent.id}`);
    assert.equal(check.body.status, 'partially_failed');
    assert.equal(check.body.lines[1].error, 'MOCK: recipient failed');
    assert.deepEqual(Object.keys(mem.saved().paid_keys), ['w_a:2026-W49']);
    assert.equal((await api('GET', `payslips/w_b/${W49}`)).status, 404);
  });

  test('a reserve that fails after the batch is accepted keeps its status and reason', async () => {
    const execute = pay.executeRun;
    pay.executeRun = async (run, tokens) => ({
      ...(await execute(run, tokens)),
      status: 'partially_failed',
      reserve: { ...run.reserve, status: 'failed' },
      error: { code: 'PROVIDER_ERROR', message: 'CIS reserve: MOCK: refused' },
    });
    await decideGolden();
    const sent = await previewAndPay();
    assert.equal(sent.status, 'partially_failed');
    assert.equal(sent.error?.message, 'CIS reserve: MOCK: refused');
    assert.equal(mem.saved().payruns[0]!.status, 'partially_failed');
  });

  test('an empty payoutToken on a draft run is 400 and sends nothing (§8 4a)', async () => {
    await decideGolden();
    const preview = await api('POST', 'payruns/preview', { period: W49 });
    const res = await api('POST', `payruns/${preview.body.run.id}/pay`, {
      tokens: { payoutToken: '', reserveToken: preview.body.tokens.reserveToken },
    });
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.equal(res.body.error.code, 'BAD_REQUEST');
    assert.equal(pay.calls.execute.length, 0);
    assert.equal(mem.saved().payruns[0]!.status, 'draft');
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
    assert.equal(mem.saved().payruns.length, 0);

    setup({}, '');
    const unset = await api('POST', 'payruns/preview', { period: W49 });
    assert.equal(unset.status, 503);
    assert.equal(unset.body.error.code, 'NOT_CONFIGURED');

    assert.equal((await api('POST', 'payruns/preview', { period: '2026-49' })).status, 400);
  });

  // Audit fix 5: over the kit's 100 test USDC batch cap, preview used to be an opaque 500.
  test('a week over 100 test USDC is 400 BAD_AMOUNT and nothing is previewed', async () => {
    const store = mem.saved();
    store.workers[1]!.rate_pence = 300_000; // £3,000 a day × 4 days = £12,000
    mem.save(store);
    await decideGolden();
    const res = await api('POST', 'payruns/preview', { period: W49 });
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.equal(res.body.error.code, 'BAD_AMOUNT');
    assert.match(res.body.error.message, /100 test USDC/);
    assert.equal(pay.calls.preview, 0);
    assert.deepEqual(mem.saved().payruns, []);
  });

  test('unknown runs, payslips and paths are 404', async () => {
    assert.equal((await api('GET', 'payruns/run_nope')).status, 404);
    assert.equal((await api('GET', `payslips/w_a/${W49}`)).status, 404);
    const res = await api('GET', 'nope');
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, 'NOT_FOUND');
  });
});

describe('payslip verify (CONTRACT §9)', () => {
  test('checks the worker leg and the reserve leg against what the run paid', async () => {
    await decideGolden();
    const sent = await previewAndPay();
    const paid = (await api('GET', `payruns/${sent.id}`)).body as PayRun;
    const res = await api('GET', `payslips/w_a/${W49}/verify`);
    assert.equal(res.status, 200);
    assert.deepEqual(pay.calls.verify, [
      {
        signature: paid.lines[0]!.signature,
        destination: 'So11111111111111111111111111111111111111112',
        usdc: '6.952000',
      },
      { signature: paid.reserve.signature, destination: RESERVE, usdc: '1.738000' },
    ]);
    assert.deepEqual(res.body.worker, {
      matchesExpected: true,
      rejections: [],
      explorer: `https://explorer.solana.com/tx/${paid.lines[0]!.signature}?cluster=devnet`,
    });
    assert.equal(res.body.reserve.matchesExpected, true);
  });

  test('a mismatch from the chain check is passed through, not hidden', async () => {
    setup({
      verify: async (signature) => ({
        matchesExpected: false,
        rejections: [{ code: 'wrong_amount', reason: 'Amount does not match' }],
        explorer: `https://explorer.solana.com/tx/${signature}?cluster=devnet`,
      }),
    });
    await decideGolden();
    const sent = await previewAndPay();
    await api('GET', `payruns/${sent.id}`);
    const res = await api('GET', `payslips/w_b/${W49}/verify`);
    assert.equal(res.status, 200);
    assert.equal(res.body.worker.matchesExpected, false);
    assert.equal(res.body.worker.rejections[0].code, 'wrong_amount');
    assert.equal(pay.calls.verify[0]!.usdc, '7.200000');
  });

  test('a week with no CIS has no reserve leg to check', async () => {
    for (const id of ['e_b_1', 'e_b_2', 'e_b_3', 'e_b_5'])
      await api('POST', `entries/${id}/approve`, { manager: 'Site Manager' });
    const sent = await previewAndPay();
    await api('GET', `payruns/${sent.id}`);
    const res = await api('GET', `payslips/w_b/${W49}/verify`);
    assert.equal(res.status, 200);
    assert.equal(res.body.worker.matchesExpected, true);
    assert.equal(res.body.reserve, null);
    assert.equal(pay.calls.verify.length, 1);
  });

  test('unpaid or unknown workers are 404 and nothing is checked', async () => {
    assert.equal((await api('GET', `payslips/w_a/${W49}/verify`)).body.error.code, 'NOT_PAID');
    assert.equal((await api('GET', `payslips/w_zz/${W49}/verify`)).status, 404);
    assert.equal((await api('GET', 'payslips/w_a/2026-49/verify')).status, 400);
    await decideGolden();
    await previewAndPay(); // pending, not settled yet
    assert.equal((await api('GET', `payslips/w_a/${W49}/verify`)).status, 404);
    assert.equal(pay.calls.verify.length, 0);
  });

  test('a chain check that is not set up answers NOT_CONFIGURED', async () => {
    setup({
      verify: () => Promise.reject(new MockPayError('NOT_CONFIGURED', 'MOCK: no RPC')),
    });
    await decideGolden();
    const sent = await previewAndPay();
    await api('GET', `payruns/${sent.id}`);
    const res = await api('GET', `payslips/w_a/${W49}/verify`);
    assert.equal(res.status, 503);
    assert.equal(res.body.error.code, 'NOT_CONFIGURED');
  });
});

// Already covered above: 0 for unknown, 1 (ALREADY_PAID + paid[]), 3, 4 (draft), 4a for unknown,
// 5 TERMS_CHANGED / PROVIDER_ERROR / OUTCOME_UNKNOWN / accepted, 6 paid and partially_failed.
// These add the rest, all through the HTTP routes with the MOCK app/pay.
describe('CONTRACT §8 branches', () => {
  const pending = () => setup({ settle: 'processing' });

  async function reserveFailed(): Promise<PayRun> {
    setup({ execute: ['RESERVE_FAILED'] });
    await decideGolden();
    const sent = await previewAndPay();
    assert.equal(sent.status, 'partially_failed');
    return sent;
  }

  test('0: a pending run blocks a new preview and returns the run', async () => {
    pending();
    await decideGolden();
    const sent = await previewAndPay();
    const res = await api('POST', 'payruns/preview', { period: W49 });
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'RUN_IN_PROGRESS');
    assert.equal(res.body.run.id, sent.id);
    assert.equal(res.body.run.status, 'pending');
    assert.equal(pay.calls.preview, 1);
  });

  test('0: a partially_failed run with a failed worker leg blocks a new preview', async () => {
    setup({ failWorkers: ['w_b'] });
    await decideGolden();
    const sent = await previewAndPay();
    await api('GET', `payruns/${sent.id}`);
    const res = await api('POST', 'payruns/preview', { period: W49 });
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'RUN_IN_PROGRESS');
    assert.equal(res.body.run.status, 'partially_failed');
    assert.equal(pay.calls.preview, 1);
  });

  test('5: RESERVE_FAILED keeps partially_failed, the reserve failed and the reason', async () => {
    const sent = await reserveFailed();
    assert.equal(sent.reserve.status, 'failed');
    assert.equal(sent.reserve.signature, undefined);
    assert.deepEqual(sent.error, { code: 'PROVIDER_ERROR', message: 'MOCK: CIS reserve refused' });
    assert.deepEqual(
      sent.lines.map((l) => l.status),
      ['processing', 'processing'],
    );
    assert.equal(mem.saved().payruns[0]!.status, 'partially_failed');
  });

  test('0r: worker legs not settled yet → RUN_IN_PROGRESS for preview and pay', async () => {
    const sent = await reserveFailed();
    const res = await api('POST', 'payruns/preview', { period: W49 });
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'RUN_IN_PROGRESS');
    const payRes = await api('POST', `payruns/${sent.id}/pay`, {
      tokens: { payoutToken: '', reserveToken: 'MOCK-reserve-1' },
    });
    assert.equal(payRes.status, 409);
    assert.equal(payRes.body.error.code, 'RUN_IN_PROGRESS');
    assert.equal(pay.calls.execute.length, 1);
  });

  test('6 then 0r: workers settle, the reserve stays failed, and the reserve-only retry pays', async () => {
    const sent = await reserveFailed();
    const settled = await api('GET', `payruns/${sent.id}`);
    assert.equal(settled.body.status, 'partially_failed');
    assert.deepEqual(
      settled.body.lines.map((l: { status: string }) => l.status),
      ['confirmed', 'confirmed'],
    );
    assert.equal(settled.body.reserve.status, 'failed');
    assert.equal(settled.body.reserve.signature, undefined);
    assert.deepEqual(Object.keys(mem.saved().paid_keys).sort(), ['w_a:2026-W49', 'w_b:2026-W49']);

    const preview = await api('POST', 'payruns/preview', { period: W49 });
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.run.id, sent.id);
    assert.equal(preview.body.run.status, 'partially_failed');
    assert.equal(preview.body.run.reserve.reference, sent.reserve.reference);
    assert.equal(preview.body.run.hash, GOLDEN_HASH);
    assert.equal(preview.body.tokens.payoutToken, '');
    assert.notEqual(preview.body.tokens.reserveToken, '');

    const retry = await api('POST', `payruns/${sent.id}/pay`, { tokens: preview.body.tokens });
    assert.equal(retry.status, 200, JSON.stringify(retry.body));
    assert.equal(retry.body.status, 'pending');
    assert.equal(retry.body.error, undefined);
    assert.deepEqual(pay.calls.execute[1], preview.body.tokens);

    const done = await api('GET', `payruns/${sent.id}`);
    assert.equal(done.body.status, 'paid');
    assert.equal(done.body.reserve.status, 'confirmed');
    assert.ok(done.body.reserve.signature);
    assert.equal(mem.saved().payruns.length, 1);
    assert.equal(pay.calls.execute.length, 2);
  });

  test('0r: hours changed since the run was paid → TERMS_CHANGED, nothing previewed', async () => {
    const sent = await reserveFailed();
    await api('GET', `payruns/${sent.id}`);
    // A paid week is closed for approvals, so change the store directly.
    const store = mem.saved();
    store.entries.find((e) => e.id === 'e_b_4')!.status = 'approved';
    mem.save(store);
    const res = await api('POST', 'payruns/preview', { period: W49 });
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'TERMS_CHANGED');
    assert.equal(pay.calls.preview, 1);
  });

  test('0r: pay with a non-empty payoutToken is 400 and sends nothing', async () => {
    const sent = await reserveFailed();
    await api('GET', `payruns/${sent.id}`);
    const preview = await api('POST', 'payruns/preview', { period: W49 });
    const res = await api('POST', `payruns/${sent.id}/pay`, {
      tokens: { payoutToken: 'MOCK-payout-1', reserveToken: preview.body.tokens.reserveToken },
    });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'BAD_REQUEST');
    assert.equal(pay.calls.execute.length, 1);
    assert.equal(mem.saved().payruns[0]!.status, 'partially_failed');
  });

  test('4a: paying a failed run is NOT_PREVIEWED and sends nothing', async () => {
    setup({ execute: ['PROVIDER_ERROR'] });
    await decideGolden();
    const failed = await previewAndPay();
    const res = await api('POST', `payruns/${failed.id}/pay`, {
      tokens: { payoutToken: 'MOCK-payout-1', reserveToken: 'MOCK-reserve-1' },
    });
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'NOT_PREVIEWED');
    assert.equal(pay.calls.execute.length, 1);
  });

  test('4a: paying a pending run is RUN_IN_PROGRESS and sends nothing', async () => {
    pending();
    await decideGolden();
    const sent = await previewAndPay();
    const res = await api('POST', `payruns/${sent.id}/pay`, {
      tokens: { payoutToken: 'MOCK-payout-1', reserveToken: 'MOCK-reserve-1' },
    });
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'RUN_IN_PROGRESS');
    assert.equal(res.body.run.status, 'pending');
    assert.equal(pay.calls.execute.length, 1);
  });

  test('4b: the run is saved as unknown before app/pay is called', async () => {
    await decideGolden();
    const execute = pay.executeRun;
    let during: PayRun | undefined;
    pay.executeRun = async (run, tokens) => {
      during = structuredClone(mem.saved().payruns[0]);
      return execute(run, tokens);
    };
    await previewAndPay();
    assert.equal(during?.status, 'unknown');
    assert.equal(during?.error?.code, 'OUTCOME_UNKNOWN');
    assert.equal(mem.saved().payruns[0]!.status, 'pending');
  });

  test('5: kit repeated → ALREADY_PAID with paid[], and no second payment', async () => {
    setup({ execute: ['ALREADY_PAID'] });
    await decideGolden();
    const preview = await api('POST', 'payruns/preview', { period: W49 });
    const res = await api('POST', `payruns/${preview.body.run.id}/pay`, {
      tokens: preview.body.tokens,
    });
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'ALREADY_PAID');
    assert.ok(Array.isArray(res.body.paid));
    assert.equal(res.body.run.id, preview.body.run.id);
    // Kept in flight so Check status reads the original result back; never a payable draft.
    assert.equal(mem.saved().payruns[0]!.status, 'pending');
    assert.equal(pay.calls.execute.length, 1);
  });

  test('6: legs still processing keep the run pending, with nothing written to paid_keys', async () => {
    pending();
    await decideGolden();
    const sent = await previewAndPay();
    const res = await api('GET', `payruns/${sent.id}`);
    assert.equal(res.body.status, 'pending');
    assert.ok(res.body.lines.every((l: { signature?: string }) => l.signature));
    assert.deepEqual(mem.saved().paid_keys, {});
    assert.equal(mem.saved().payruns[0]!.status, 'pending');
  });
});

describe('expenses and client invoices (issue #39)', () => {
  const job = { site_id: 'site_leeds_01', client: 'Leeds Homes Ltd', contract_pence: 1_000_001 };
  async function newJob(): Promise<string> {
    const res = await api('POST', 'jobs', job);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body.id;
  }

  test('an expense is submitted, decided once, and leaves the golden pay run alone', async () => {
    const jobId = await newJob();
    const add = await api('POST', 'expenses', {
      worker_id: 'w_a',
      job_id: jobId,
      date: '2026-12-02',
      amount_pence: 4250,
      what: 'Mortar mix, 10 bags',
    });
    assert.equal(add.status, 200, JSON.stringify(add.body));
    assert.equal(add.body.id, 'x_a_1');
    assert.equal(add.body.status, 'submitted');
    const ok = await api('POST', 'expenses/x_a_1/approve', { manager: 'Site Manager' });
    assert.equal(ok.body.status, 'approved');
    assert.equal(ok.body.decided_by, 'Site Manager');
    const again = await api('POST', 'expenses/x_a_1/reject', { manager: 'M', reason: 'no' });
    assert.equal(again.status, 409);
    const listed = await api('GET', `expenses?period=${W49}&status=approved&job_id=${jobId}`);
    assert.deepEqual(
      listed.body.map((x: { id: string }) => x.id),
      ['x_a_1'],
    );
    await decideGolden();
    const preview = await api('POST', 'payruns/preview', { period: W49 });
    assert.equal(preview.body.run.hash, GOLDEN_HASH);
    assert.equal(preview.body.run.totals.gross_pence, 158900);
  });

  async function addExpense(jobId: string, date = '2026-12-02', amount_pence = 4250) {
    const res = await api('POST', 'expenses', {
      worker_id: 'w_a',
      job_id: jobId,
      date,
      amount_pence,
      what: 'Mortar mix, 10 bags',
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body.id as string;
  }

  test('an expense is not decided while its week run is pending, unknown or partially_failed', async () => {
    const cases: [MockPayOptions, string][] = [
      [{ settle: 'processing' }, 'pending'],
      [{ execute: ['OUTCOME_UNKNOWN'] }, 'unknown'],
      [{ execute: ['RESERVE_FAILED'] }, 'partially_failed'],
    ];
    for (const [options, status] of cases) {
      setup(options);
      const jobId = await newJob();
      const id = await addExpense(jobId);
      await decideGolden();
      const preview = await api('POST', 'payruns/preview', { period: W49 });
      const sent = await api('POST', `payruns/${preview.body.run.id}/pay`, {
        tokens: preview.body.tokens,
      });
      assert.equal(sent.body.status, status);
      for (const [route, body] of [
        ['approve', { manager: 'M' }],
        ['reject', { manager: 'M', reason: 'no' }],
      ] as const) {
        const res = await api('POST', `expenses/${id}/${route}`, body);
        assert.equal(res.status, 409, `${status} ${route}`);
        assert.equal(res.body.error.code, 'RUN_IN_PROGRESS');
        assert.equal(res.body.run.status, status);
      }
      const saved = mem.saved().expenses!.find((x) => x.id === id)!;
      assert.equal(saved.status, 'submitted');
    }
  });

  test("an expense in a worker's paid week is refused with the original payments", async () => {
    const jobId = await newJob();
    const id = await addExpense(jobId);
    const nextWeek = await addExpense(jobId, '2026-12-08', 100);
    await decideGolden();
    const sent = await previewAndPay();
    assert.equal((await api('GET', `payruns/${sent.id}`)).body.status, 'paid');
    for (const [route, body] of [
      ['approve', { manager: 'M' }],
      ['reject', { manager: 'M', reason: 'no' }],
    ] as const) {
      const res = await api('POST', `expenses/${id}/${route}`, body);
      assert.equal(res.status, 409, route);
      assert.equal(res.body.error.code, 'ALREADY_PAID');
      assert.deepEqual(
        res.body.paid.map((p: { worker_id: string; run_id: string }) => [p.worker_id, p.run_id]),
        [
          ['w_a', sent.id],
          ['w_b', sent.id],
        ],
      );
      assert.ok(res.body.paid.every((p: { explorer: string }) => p.explorer.includes('devnet')));
    }
    assert.equal(mem.saved().expenses!.find((x) => x.id === id)!.status, 'submitted');
    // Another week of the same worker is still open.
    const later = await api('POST', `expenses/${nextWeek}/approve`, { manager: 'M' });
    assert.equal(later.status, 200, JSON.stringify(later.body));
  });

  test("an approved expense raises its worker's usdc and leaves the hash and CIS alone", async () => {
    const jobId = await newJob();
    const approved = await addExpense(jobId); // w_a, W49, £42.50
    const pending = await addExpense(jobId, '2026-12-03', 999); // stays submitted: never paid
    await decideGolden();
    const before = (await api('POST', 'payruns/preview', { period: W49 })).body.run as PayRun;
    assert.equal(before.hash, GOLDEN_HASH);
    assert.equal((await api('POST', `expenses/${approved}/approve`, { manager: 'M' })).status, 200);
    const res = await api('POST', 'payruns/preview', { period: W49 });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const after = res.body.run as PayRun;
    assert.equal(after.id, before.id, 'the draft is previewed again in place');
    assert.equal(after.hash, GOLDEN_HASH);
    assert.deepEqual(after.totals, { ...before.totals, expenses_pence: 4250 });
    assert.deepEqual(after.reserve, before.reserve);
    const [a0, b0] = before.lines;
    const [a1, b1] = after.lines;
    assert.deepEqual(b1, b0, 'w_b unchanged');
    assert.equal(a1!.cis_pence, a0!.cis_pence);
    assert.equal(a1!.net_pence, a0!.net_pence);
    assert.deepEqual(a1!.expense_ids, [approved]);
    assert.equal(a1!.expenses_pence, 4250);
    // Base units: £42.50 at demo scale is 4250 × 100 = 425000 (0.425 test USDC).
    const units = (usdc: string) => BigInt(usdc.replace('.', ''));
    assert.equal(units(a1!.usdc) - units(a0!.usdc), 425_000n);
    assert.equal(a1!.reference, a0!.reference);
    assert.ok(!a1!.expense_ids!.includes(pending));
  });

  // Audit fix 1: expenses are outside the hash, so the hash alone can't tell pay that one changed.
  test('an expense approved between preview and pay is TERMS_CHANGED, and nothing is sent', async () => {
    const jobId = await newJob();
    const id = await addExpense(jobId);
    await decideGolden();
    const preview = await api('POST', 'payruns/preview', { period: W49 });
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.run.totals.expenses_pence, undefined);
    assert.equal((await api('POST', `expenses/${id}/approve`, { manager: 'M' })).status, 200);
    const res = await api('POST', `payruns/${preview.body.run.id}/pay`, {
      tokens: preview.body.tokens,
    });
    assert.equal(res.status, 409, JSON.stringify(res.body));
    assert.equal(res.body.error.code, 'TERMS_CHANGED');
    assert.equal(pay.calls.execute.length, 0);
    assert.equal(mem.saved().payruns[0]!.status, 'draft');
    // Preview again picks the expense up, and that run pays it.
    const again = await api('POST', 'payruns/preview', { period: W49 });
    assert.deepEqual(again.body.run.lines[0].expense_ids, [id]);
    const sent = await api('POST', `payruns/${again.body.run.id}/pay`, {
      tokens: again.body.tokens,
    });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.deepEqual(pay.calls.execute.length, 1);
  });

  test('an expense rejected between preview and pay is TERMS_CHANGED too', async () => {
    const jobId = await newJob();
    const id = await addExpense(jobId);
    await decideGolden();
    assert.equal((await api('POST', `expenses/${id}/approve`, { manager: 'M' })).status, 200);
    const preview = await api('POST', 'payruns/preview', { period: W49 });
    assert.equal(preview.body.run.totals.expenses_pence, 4250);
    // A decided expense can't be decided again, so change the store directly.
    const store = mem.saved();
    store.expenses!.find((x) => x.id === id)!.status = 'rejected';
    mem.save(store);
    const res = await api('POST', `payruns/${preview.body.run.id}/pay`, {
      tokens: preview.body.tokens,
    });
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'TERMS_CHANGED');
    assert.equal(pay.calls.execute.length, 0);
  });

  test('0r: an expense approved after the batch was accepted never alters the stored run', async () => {
    setup({ execute: ['RESERVE_FAILED'] });
    const jobId = await newJob();
    const id = await addExpense(jobId);
    await decideGolden();
    const sent = await previewAndPay();
    assert.equal(sent.status, 'partially_failed');
    await api('GET', `payruns/${sent.id}`); // workers settle, the reserve stays failed
    // The route refuses the decision while the run is partially_failed.
    const refused = await api('POST', `expenses/${id}/approve`, { manager: 'M' });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.error.code, 'RUN_IN_PROGRESS');
    // Even if the store is changed behind the routes' back, the reserve retry refuses to go on.
    const store = mem.saved();
    store.expenses!.find((x) => x.id === id)!.status = 'approved';
    mem.save(store);
    const res = await api('POST', 'payruns/preview', { period: W49 });
    assert.equal(res.status, 409, JSON.stringify(res.body));
    assert.equal(res.body.error.code, 'TERMS_CHANGED');
    assert.equal(pay.calls.preview, 1);
    assert.equal(mem.saved().payruns[0]!.lines[0]!.expense_ids, undefined);
  });

  test('bad expenses and jobs are refused', async () => {
    const jobId = await newJob();
    const base = { worker_id: 'w_a', job_id: jobId, date: '2026-12-02', what: 'Fuel' };
    for (const amount_pence of [0, -5, 12.5, '10', 100_000_01])
      assert.equal((await api('POST', 'expenses', { ...base, amount_pence })).status, 400);
    assert.equal(
      (await api('POST', 'expenses', { ...base, job_id: 'job_nope', amount_pence: 100 })).status,
      404,
    );
    assert.equal((await api('POST', 'jobs', { ...job, stages_pct: [50, 50, 10] })).status, 400);
    assert.equal((await api('POST', 'jobs', { ...job, site_id: 'site_nope' })).status, 404);
  });

  // Audit fix 5: the kit refuses an invoice over 100 test USDC (demoAmount in src/payments/values.ts).
  test('a job whose stage is over 100 test USDC is refused, and exactly 100 is allowed', async () => {
    const over = await api('POST', 'jobs', { ...job, contract_pence: 4_000_000 }); // middle £16,000
    assert.equal(over.status, 400);
    assert.equal(over.body.error.code, 'BAD_AMOUNT');
    assert.match(over.body.error.message, /100 test USDC/);
    assert.equal(((mem.saved() as ExtrasStore).jobs ?? []).length, 0);
    const edge = await api('POST', 'jobs', {
      ...job,
      contract_pence: 2_500_000,
      stages_pct: [40, 40, 20],
    });
    assert.equal(edge.status, 200, JSON.stringify(edge.body));
  });

  test('a final stage pushed over 100 test USDC by expenses is 400 and nothing is created', async () => {
    const jobId = await newJob(); // final labour 300,001 p
    for (const label of ['deposit', 'middle']) {
      const inv = await api('POST', `jobs/${jobId}/invoices/${label}`, {});
      await api('GET', `invoices/${inv.body.id}`); // MOCK: paid
    }
    const x = await addExpense(jobId, '2026-12-08', 700_000); // final = 1,000,001 p
    assert.equal((await api('POST', `expenses/${x}/approve`, { manager: 'M' })).status, 200);
    const res = await api('POST', `jobs/${jobId}/invoices/final`, {});
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.equal(res.body.error.code, 'BAD_AMOUNT');
    assert.equal(pay.calls.invoices.length, 2);
    assert.equal(
      (mem.saved() as ExtrasStore).invoices!.some((i) => i.id === `inv-${jobId}-final`),
      false,
    );
  });

  test('stages are 30/40/30 to the penny, and the final bills approved expenses', async () => {
    const jobId = await newJob();
    for (const [amount_pence, approve] of [
      [4250, true],
      [999, false],
    ] as const) {
      const x = await api('POST', 'expenses', {
        worker_id: 'w_b',
        job_id: jobId,
        date: '2026-12-03',
        amount_pence,
        what: 'Fuel',
      });
      const route = approve ? 'approve' : 'reject';
      await api('POST', `expenses/${x.body.id}/${route}`, { manager: 'M', reason: 'dup' });
    }
    const list = await api('GET', `jobs/${jobId}/invoices`);
    assert.deepEqual(
      list.body.map((i: { label: string; amount_pence: number; status: string }) => [
        i.label,
        i.amount_pence,
        i.status,
      ]),
      [
        ['deposit', 300_000, 'draft'],
        ['middle', 400_000, 'draft'],
        ['final', 300_001 + 4250, 'draft'],
      ],
    );
    assert.equal(list.body[0].reference, `inv-${jobId}-deposit`);
    assert.equal(list.body[0].usdc, '30.000000');
  });

  test('a stage is issued once, in order, and the payer link is never stored', async () => {
    const jobId = await newJob();
    const early = await api('POST', `jobs/${jobId}/invoices/middle`, {});
    assert.equal(early.status, 409);
    assert.equal(early.body.error.code, 'STAGE_ORDER');
    const issued = await api('POST', `jobs/${jobId}/invoices/deposit`, {});
    assert.equal(issued.status, 200, JSON.stringify(issued.body));
    assert.equal(issued.body.status, 'awaiting_payment');
    assert.match(issued.body.payment_url, /^https:\/\/platform-devnet\.solana\.com\/pay\//);
    assert.equal(JSON.stringify(mem.saved()).includes('payment_url'), false);
    const twice = await api('POST', `jobs/${jobId}/invoices/deposit`, {});
    assert.equal(twice.body.error.code, 'ALREADY_INVOICED');
    const paid = await api('GET', `invoices/${issued.body.id}`);
    assert.equal(paid.body.status, 'paid');
    assert.ok(paid.body.signature);
    assert.equal((await api('POST', `jobs/${jobId}/invoices/middle`, {})).status, 200);
    assert.deepEqual(pay.calls.invoices, [`inv-${jobId}-deposit`, `inv-${jobId}-middle`]);
  });

  test('an expired stage is issued again under a new reference', async () => {
    setup({ invoice: 'expired' });
    const jobId = await newJob();
    const first = await api('POST', `jobs/${jobId}/invoices/deposit`, {});
    assert.equal((await api('GET', `invoices/${first.body.id}`)).body.status, 'expired');
    const again = await api('POST', `jobs/${jobId}/invoices/deposit`, {});
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.equal(again.body.reference, `inv-${jobId}-deposit-2`);
  });

  test('an unknown invoice is refreshed through invoiceStatus; a draft one is not', async () => {
    const jobId = await newJob();
    // The create call got no answer, so the invoice stays "unknown".
    const create = pay.createInvoice!;
    pay.createInvoice = async () => {
      throw new MockPayError('OUTCOME_UNKNOWN', 'MOCK: no answer');
    };
    const lost = await api('POST', `jobs/${jobId}/invoices/deposit`, {});
    assert.equal(lost.status, 409);
    const id = `inv-${jobId}-deposit`;
    assert.equal(
      (mem.saved() as ExtrasStore).invoices!.find((i) => i.id === id)!.status,
      'unknown',
    );
    pay.createInvoice = create;
    pay.invoiceStatus = async () => {
      throw new MockPayError('OUTCOME_UNKNOWN', 'MOCK: still no answer');
    };
    const still = await api('GET', `invoices/${id}`);
    assert.equal(still.status, 200, JSON.stringify(still.body));
    assert.equal(still.body.status, 'unknown');
    const asked: string[] = [];
    pay.invoiceStatus = async (inv) => {
      asked.push(inv.reference);
      return { status: 'awaiting_payment' };
    };
    const res = await api('GET', `invoices/${id}`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.status, 'awaiting_payment');
    assert.deepEqual(asked, [id]);
    assert.equal(
      (mem.saved() as ExtrasStore).invoices!.find((i) => i.id === id)!.status,
      'awaiting_payment',
    );

    // A refused create stores nothing (audit fix 2), so there is nothing to refresh.
    const draftJob = await newJob();
    pay.createInvoice = async () => {
      throw new MockPayError('PROVIDER_ERROR', 'MOCK: refused');
    };
    await api('POST', `jobs/${draftJob}/invoices/deposit`, {});
    const draft = await api('GET', `invoices/inv-${draftJob}-deposit`);
    assert.equal(draft.status, 404);
    assert.deepEqual(asked, [id]);
  });

  // Audit fix 2: a refused create used to leave a stored draft, which jobInvoices returns frozen.
  test('a refused final invoice stores nothing, so expenses approved later still reach it', async () => {
    const jobId = await newJob();
    for (const label of ['deposit', 'middle']) {
      const inv = await api('POST', `jobs/${jobId}/invoices/${label}`, {});
      assert.equal(inv.status, 200, JSON.stringify(inv.body));
      await api('GET', `invoices/${inv.body.id}`); // MOCK: paid
    }
    const create = pay.createInvoice!;
    pay.createInvoice = async () => {
      throw new MockPayError('PROVIDER_ERROR', 'MOCK: refused');
    };
    const refused = await api('POST', `jobs/${jobId}/invoices/final`, {});
    assert.equal(refused.status, 502);
    const id = `inv-${jobId}-final`;
    assert.equal(
      (mem.saved() as ExtrasStore).invoices!.some((i) => i.id === id),
      false,
      'nothing was created, so nothing is stored',
    );
    const x = await addExpense(jobId, '2026-12-08', 1234);
    assert.equal((await api('POST', `expenses/${x}/approve`, { manager: 'M' })).status, 200);
    const final = (await api('GET', `jobs/${jobId}/invoices`)).body[2];
    assert.equal(final.status, 'draft');
    assert.equal(final.amount_pence, 300_001 + 1234);
    assert.deepEqual(final.expense_ids, [x]);
    pay.createInvoice = create;
    const issued = await api('POST', `jobs/${jobId}/invoices/final`, {});
    assert.equal(issued.status, 200, JSON.stringify(issued.body));
    assert.equal(issued.body.amount_pence, 300_001 + 1234);
    assert.equal(issued.body.reference, id, 'the retry reuses the reference');
  });

  test('a refused reissue of an expired stage keeps the expired row and its reference count', async () => {
    setup({ invoice: 'expired' });
    const jobId = await newJob();
    const first = await api('POST', `jobs/${jobId}/invoices/deposit`, {});
    assert.equal((await api('GET', `invoices/${first.body.id}`)).body.status, 'expired');
    const create = pay.createInvoice!;
    pay.createInvoice = async () => {
      throw new MockPayError('PROVIDER_ERROR', 'MOCK: refused');
    };
    assert.equal((await api('POST', `jobs/${jobId}/invoices/deposit`, {})).status, 502);
    const kept = (mem.saved() as ExtrasStore).invoices!.find((i) => i.id === first.body.id)!;
    assert.equal(kept.status, 'expired');
    assert.equal(kept.reference, `inv-${jobId}-deposit`);
    pay.createInvoice = create;
    const again = await api('POST', `jobs/${jobId}/invoices/deposit`, {});
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.equal(again.body.reference, `inv-${jobId}-deposit-2`);
  });

  test('once the final invoice is out, its expenses are fixed', async () => {
    setup();
    const jobId = await newJob();
    for (const label of ['deposit', 'middle', 'final']) {
      const inv = await api('POST', `jobs/${jobId}/invoices/${label}`, {});
      assert.equal(inv.status, 200, JSON.stringify(inv.body));
      await api('GET', `invoices/${inv.body.id}`);
    }
    const late = await api('POST', 'expenses', {
      worker_id: 'w_a',
      job_id: jobId,
      date: '2026-12-04',
      amount_pence: 500,
      what: 'Late receipt',
    });
    const decided = await api('POST', `expenses/${late.body.id}/approve`, { manager: 'M' });
    assert.equal(decided.status, 409);
    assert.equal(decided.body.error.code, 'ALREADY_INVOICED');
  });

  test('without app/pay invoice support, issuing answers NOT_CONFIGURED and saves nothing', async () => {
    const jobId = await newJob();
    delete (pay as Partial<MockPay>).createInvoice;
    const res = await api('POST', `jobs/${jobId}/invoices/deposit`, {});
    assert.equal(res.status, 503);
    assert.deepEqual((mem.saved() as { invoices?: unknown[] }).invoices ?? [], []);
  });
});
