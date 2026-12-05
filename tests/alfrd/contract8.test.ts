// CONTRACT §8 "Send and retry protocol": one offline test per branch, through the real routes and
// app/core, an in-memory store and an injected fake app/pay (built on the MOCK in app/mock-pay.ts).
// Nothing here touches data/, SDP, Solana or the network beyond 127.0.0.1, and no funds move.
//
// Branch → test that covers it ("here" = this file):
//
// preview(period)
//   0   pending / unknown / partially_failed → 409 RUN_IN_PROGRESS with `run`
//         here: "§8 0: ..." (all three statuses, asserts body.run)
//         also: routes.test.ts "an unknown outcome is shown as unknown, with no way to send again",
//               pay.test.ts "through the real routes: ...", reserve-retry.test.ts (workers processing)
//   0r  reserve retry allowed, payoutToken "" and the same cis- reference
//         reserve-retry.test.ts "a failed CIS reserve is retried alone with the same reference, ..."
//   0r  hash differs → 409 TERMS_CHANGED                     here: "§8 0r: ... TERMS_CHANGED"
//   0r  balance < reserve amount → 402 INSUFFICIENT_FUNDS    here: "§8 0r: ... INSUFFICIENT_FUNDS"
//   0r  run keeps its id, references and status             here: "§8 0r: the run keeps ..."
//   1   every worker paid → 409 ALREADY_PAID with `paid`
//         routes.test.ts "preview then pay then confirm, and a repeat is refused with the original links"
//   3   balance < total → 402 INSUFFICIENT_FUNDS, nothing previewed
//         routes.test.ts "preview errors: nothing approved, short of funds, no reserve wallet"
//   4   previewRun → tokens, run stored "draft"
//         routes.test.ts "preview sends nothing and returns the golden amounts"
//
// pay(run_id, tokens)
//   4a  a "draft" run is payable        routes.test.ts "preview then pay then confirm, ..."
//   4a  reserve retry pays with payoutToken "" reserve-retry.test.ts (second pay)
//   4a  reserve retry with a payoutToken → refused        here: "§8 4a: a reserve retry ..."
//   4a  "failed" → 409 NOT_PREVIEWED                       here: "§8 4a: a failed run ..."
//   4a  "pending", "unknown", other "partially_failed" → 409 RUN_IN_PROGRESS
//         here: "§8 4a: ... RUN_IN_PROGRESS"; also routes.test.ts (unknown)
//   4a  payoutToken "" refused outside a reserve retry     here: "§8 4a: payoutToken \"\" ..." (todo,
//         see the test; routes.test.ts "an empty payoutToken ... reaches app/pay" asserts the opposite)
//   4b  run saved "unknown" before executeRun              here: "§8 4b: ..."
//   5   kit repeated: true → ALREADY_PAID, no second payment   here: "§8 5: kit repeated ..."
//         (app/pay level: pay.test.ts "a repeat gives ALREADY_PAID and never calls execute again")
//   5   kit 409 different terms → TERMS_CHANGED
//         routes.test.ts "kit-level refusals map to their HTTP status and leave the draft payable"
//   5   intent "error" → failed, reason, retry with the same references
//         routes.test.ts "a provider error can be retried with the same run and references"
//   5   intent "unknown" → unknown, no retry
//         routes.test.ts "an unknown outcome is shown as unknown, with no way to send again"
//   5   accepted → pending        routes.test.ts "preview then pay then confirm, ..."
//   5   batch accepted, reserve "failed" → kept partially_failed with error
//         routes.test.ts "a reserve that fails after the batch is accepted keeps its status and reason"
//   5   batch accepted, reserve "unknown" → kept unknown with error   here: "§8 5: ... reserve unknown"
//
// refresh(run_id)
//   6   all legs confirmed|finalized → paid, paid_keys per worker
//         routes.test.ts "preview then pay then confirm, ...", runs.test.ts "settleRun: all legs done → paid"
//   6   a worker leg failed → partially_failed with which leg and why
//         routes.test.ts "a failed leg makes the run partially failed and only settled workers count as paid"
//   6   the reserve leg failed → partially_failed with which leg and why   here: "§8 6: a failed reserve ..."
//   6   still processing → pending, signatures shown as they appear   here: "§8 6: still processing ..."
//         (core level: runs.test.ts "settleRun: still processing stays pending ...")
//   6   confirmed is never upgraded to finalized               here: "§8 6: confirmed ..."
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { calcPayRun } from '../../app/core/calc.ts';
import type { LegStatus, PayRun, PayRunStatus, Store } from '../../app/core/types.ts';
import { createMockPay, MockPayError, type MockPay } from '../../app/mock-pay.ts';
import { createAlfrdRoutes, type StoreIO } from '../../app/routes.ts';
import { GOLDEN_HASH, RESERVE, goldenStore } from './fixtures.ts';

const W49 = '2026-W49';
const SIG_A = '1'.repeat(63) + '2';
const SIG_B = '1'.repeat(63) + '3';
const SIG_R = '1'.repeat(63) + '4';
const TOKENS = { payoutToken: 'T-payout', reserveToken: 'T-reserve' };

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

let server: Server;
let base = '';
let mem: ReturnType<typeof memoryStore>;
let pay: MockPay;
let handler: ReturnType<typeof createAlfrdRoutes>;

/** The golden week (entries already decided), optionally with a run for it already stored. */
function setup(run?: PayRun, paidKeys: Store['paid_keys'] = {}): void {
  const store = goldenStore();
  if (run) store.payruns.push(run);
  store.paid_keys = paidKeys;
  mem = memoryStore(store);
  pay = createMockPay();
  handler = createAlfrdRoutes({
    store: mem,
    pay,
    reserveWallet: RESERVE,
    now: () => Date.parse('2026-12-05T12:00:00Z'),
  });
}

/** The golden W49 run in a given state, as if it had been stored by an earlier preview/pay. */
function storedRun(
  status: PayRunStatus,
  legs?: { lines?: LegStatus; reserve?: LegStatus },
): PayRun {
  const run: PayRun = {
    ...calcPayRun(goldenStore(), W49, RESERVE),
    id: 'run_2026-W49_1',
    status,
    created_at: '2026-12-05T11:00:00.000Z',
  };
  if (status !== 'draft' && status !== 'failed') run.batch_id = 'MOCK-payrun-2026-W49';
  const lineStatus = legs?.lines;
  if (lineStatus)
    run.lines = run.lines.map((l, i) => ({
      ...l,
      status: lineStatus,
      ...(lineStatus === 'confirmed' || lineStatus === 'finalized'
        ? { signature: i === 0 ? SIG_A : SIG_B }
        : {}),
    }));
  if (legs?.reserve) run.reserve = { ...run.reserve, status: legs.reserve };
  return run;
}

/** §8 0r state: the batch settled, only the CIS reserve failed. Refresh already wrote paid_keys. */
function reserveRetrySetup(): PayRun {
  const run: PayRun = {
    ...storedRun('partially_failed', { lines: 'confirmed', reserve: 'failed' }),
    error: { code: 'PROVIDER_ERROR', message: 'CIS reserve: MOCK: refused' },
  };
  setup(run, {
    'w_a:2026-W49': { run_id: run.id, signature: SIG_A },
    'w_b:2026-W49': { run_id: run.id, signature: SIG_B },
  });
  return run;
}

async function api(method: 'GET' | 'POST', path: string, body?: unknown) {
  const res = await fetch(`${base}/api/alfrd/${path}`, {
    method,
    headers: method === 'POST' ? { Origin: base, 'Content-Type': 'application/json' } : {},
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: (await res.json()) as any };
}

before(async () => {
  server = createServer((req, res) => void handler(req, res));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => new Promise<void>((resolve) => server.close(() => resolve())));
beforeEach(() => setup());

// ---------------------------------------------------------------- preview(period)

test('§8 0: preview of a pending, unknown or partially_failed week is 409 RUN_IN_PROGRESS with the run', async () => {
  const cases: [PayRunStatus, PayRun][] = [
    ['pending', storedRun('pending', { lines: 'processing', reserve: 'processing' })],
    ['unknown', storedRun('unknown')],
    // A failed worker leg is not a reserve retry (0r), so it is still in progress.
    ['partially_failed', storedRun('partially_failed', { lines: 'failed', reserve: 'confirmed' })],
  ];
  for (const [status, run] of cases) {
    setup(run);
    const res = await api('POST', 'payruns/preview', { period: W49 });
    assert.equal(res.status, 409, status);
    assert.equal(res.body.error.code, 'RUN_IN_PROGRESS', status);
    assert.equal(res.body.run.id, run.id, status);
    assert.equal(res.body.run.status, status);
    assert.equal(pay.calls.preview, 0, `${status}: nothing previewed`);
    assert.deepEqual(mem.saved().payruns, [run], `${status}: run untouched`);
  }
});

test('§8 0r: a reserve retry whose hours changed is 409 TERMS_CHANGED and previews nothing', async () => {
  const run = reserveRetrySetup();
  // Approve the rejected day after the week was paid: the hash no longer matches.
  const store = mem.load();
  store.entries.find((e) => e.id === 'e_b_4')!.status = 'approved';
  mem.save(store);

  const res = await api('POST', 'payruns/preview', { period: W49 });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'TERMS_CHANGED');
  assert.equal(pay.calls.preview, 0);
  assert.deepEqual(mem.saved().payruns, [run]);
});

test('§8 0r: a reserve retry the employer cannot cover is 402 INSUFFICIENT_FUNDS', async () => {
  const run = reserveRetrySetup();
  // The batch is already accepted, so only the reserve amount counts against the balance.
  const seen: PayRun[] = [];
  pay.previewRun = async (r) => {
    seen.push(r);
    const balance = 1_000_000n; // 1.000000 test USDC, less than the 1.738000 reserve
    const reserve = BigInt(r.reserve.usdc.replace('.', ''));
    if (balance < reserve)
      throw new MockPayError('INSUFFICIENT_FUNDS', 'MOCK: 1.000000 < 1.738000');
    return { payoutToken: '', reserveToken: 'T-reserve', balance: '1.000000', fees: null };
  };

  const res = await api('POST', 'payruns/preview', { period: W49 });
  assert.equal(res.status, 402);
  assert.equal(res.body.error.code, 'INSUFFICIENT_FUNDS');
  assert.deepEqual(seen, [run], 'previewRun saw the stored run, not a recalculated one');
  assert.deepEqual(mem.saved().payruns, [run], 'the run keeps its status');
});

test('§8 0r: the run keeps its id, references and status, and payoutToken is ""', async () => {
  const run = reserveRetrySetup();
  const seen: PayRun[] = [];
  pay.previewRun = async (r) => {
    seen.push(r);
    return { payoutToken: '', reserveToken: 'T-reserve', balance: '100.000000', fees: null };
  };

  const res = await api('POST', 'payruns/preview', { period: W49 });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body.tokens, { payoutToken: '', reserveToken: 'T-reserve' });
  assert.deepEqual(res.body.run, run);
  assert.deepEqual(seen, [run]);
  assert.equal(res.body.run.status, 'partially_failed');
  assert.equal(res.body.run.reserve.reference, `cis-${W49}-${GOLDEN_HASH}`);
  assert.equal(res.body.run.payout_reference, `payrun-${W49}`);
  assert.deepEqual(mem.saved().payruns, [run], 'no new run, nothing rewritten');
  assert.equal(pay.calls.execute.length, 0);
});

// ---------------------------------------------------------------- pay(run_id, tokens)

test('§8 4a: a failed run is 409 NOT_PREVIEWED and sends nothing', async () => {
  const run: PayRun = {
    ...storedRun('failed'),
    error: { code: 'PROVIDER_ERROR', message: 'MOCK: PROVIDER_ERROR' },
  };
  setup(run);
  const res = await api('POST', `payruns/${run.id}/pay`, { tokens: TOKENS });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'NOT_PREVIEWED');
  assert.equal(pay.calls.execute.length, 0);
  assert.deepEqual(mem.saved().payruns, [run]);
});

test('§8 4a: a pending, unknown or other partially_failed run is 409 RUN_IN_PROGRESS', async () => {
  const cases: PayRun[] = [
    storedRun('pending', { lines: 'processing', reserve: 'processing' }),
    storedRun('unknown'),
    storedRun('partially_failed', { lines: 'failed', reserve: 'confirmed' }),
    // Reserve failed but the workers are still processing: not a reserve retry yet.
    storedRun('partially_failed', { lines: 'processing', reserve: 'failed' }),
  ];
  for (const run of cases) {
    setup(run);
    for (const tokens of [TOKENS, { payoutToken: '', reserveToken: 'T-reserve' }]) {
      const res = await api('POST', `payruns/${run.id}/pay`, { tokens });
      assert.equal(res.status, 409, run.status);
      assert.equal(res.body.error.code, 'RUN_IN_PROGRESS', run.status);
      assert.equal(res.body.run.id, run.id);
    }
    assert.equal(pay.calls.execute.length, 0, `${run.status}: nothing sent`);
    assert.deepEqual(mem.saved().payruns, [run]);
  }
});

test('§8 4a: a reserve retry must send payoutToken "" and a reserveToken', async () => {
  const run = reserveRetrySetup();
  for (const tokens of [TOKENS, { payoutToken: '', reserveToken: '' }]) {
    const res = await api('POST', `payruns/${run.id}/pay`, { tokens });
    assert.equal(res.status, 400, JSON.stringify(tokens));
    assert.equal(res.body.error.code, 'BAD_REQUEST');
  }
  assert.equal(pay.calls.execute.length, 0);
  assert.deepEqual(mem.saved().payruns, [run]);
});

test(
  '§8 4a: payoutToken "" is refused outside a reserve retry',
  {
    todo:
      'app/routes.ts execute() passes payoutToken "" through for a draft run (and routes.test.ts ' +
      '"an empty payoutToken ... reaches app/pay" asserts that). CONTRACT §8 4a says "" is ' +
      'accepted only for a reserve retry.',
  },
  async () => {
    const run = storedRun('draft');
    setup(run);
    const res = await api('POST', `payruns/${run.id}/pay`, {
      tokens: { payoutToken: '', reserveToken: 'T-reserve' },
    });
    assert.ok(res.status >= 400, `expected a refusal, got ${res.status}`);
    assert.equal(pay.calls.execute.length, 0);
    assert.equal(mem.saved().payruns[0]!.status, 'draft');
  },
);

test('§8 4b: the run is saved "unknown" before executeRun is called', async () => {
  const run = storedRun('draft');
  setup(run);
  const atCall: { status: PayRunStatus; code: string | undefined }[] = [];
  const execute = pay.executeRun;
  pay.executeRun = async (r, tokens) => {
    const stored = mem.saved().payruns.find((p) => p.id === r.id)!;
    atCall.push({ status: stored.status, code: stored.error?.code });
    return execute(r, tokens);
  };
  const res = await api('POST', `payruns/${run.id}/pay`, { tokens: TOKENS });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(atCall, [{ status: 'unknown', code: 'OUTCOME_UNKNOWN' }]);
  assert.equal(mem.saved().payruns[0]!.status, 'pending');
});

test('§8 5: kit repeated: true → 409 ALREADY_PAID, no second payment', async () => {
  const run = storedRun('draft');
  setup(run);
  pay.executeRun = async (_r, tokens) => {
    pay.calls.execute.push(tokens);
    throw new MockPayError('ALREADY_PAID', 'MOCK: repeated: true');
  };
  const res = await api('POST', `payruns/${run.id}/pay`, { tokens: TOKENS });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'ALREADY_PAID');
  assert.ok(Array.isArray(res.body.paid));
  assert.equal(res.body.run.id, run.id, 'the original run is shown');
  assert.equal(mem.saved().payruns[0]!.status, 'pending', 'not payable again');

  const again = await api('POST', `payruns/${run.id}/pay`, { tokens: TOKENS });
  assert.equal(again.status, 409);
  assert.equal(pay.calls.execute.length, 1, 'no second payment');
});

test('§8 5: batch accepted, reserve unknown → run kept "unknown" with its error', async () => {
  const run = storedRun('draft');
  setup(run);
  const execute = pay.executeRun;
  pay.executeRun = async (r, tokens) => ({
    ...(await execute(r, tokens)),
    status: 'unknown',
    reserve: { ...r.reserve },
    error: { code: 'OUTCOME_UNKNOWN', message: 'CIS reserve: MOCK: socket hang up' },
  });
  const res = await api('POST', `payruns/${run.id}/pay`, { tokens: TOKENS });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.status, 'unknown', 'not overwritten with pending');
  assert.deepEqual(res.body.error, {
    code: 'OUTCOME_UNKNOWN',
    message: 'CIS reserve: MOCK: socket hang up',
  });
  assert.equal(mem.saved().payruns[0]!.status, 'unknown');
  assert.equal(mem.saved().payruns[0]!.error?.message, 'CIS reserve: MOCK: socket hang up');

  // No retry while the outcome is unknown.
  const preview = await api('POST', 'payruns/preview', { period: W49 });
  assert.equal(preview.body.error.code, 'RUN_IN_PROGRESS');
  assert.equal(pay.calls.execute.length, 1);
});

// ---------------------------------------------------------------- refresh(run_id)

test('§8 6: a failed reserve leg makes the run partially_failed, showing which leg and why', async () => {
  const run = storedRun('pending', { lines: 'processing', reserve: 'processing' });
  setup(run);
  pay.refreshRun = async (r) => ({
    ...r,
    lines: r.lines.map((l, i) => ({
      ...l,
      status: 'confirmed' as const,
      signature: i === 0 ? SIG_A : SIG_B,
    })),
    reserve: { ...r.reserve, status: 'failed' as const },
    error: { code: 'PROVIDER_ERROR', message: 'CIS reserve transfer failed: MOCK: frozen' },
  });
  const res = await api('GET', `payruns/${run.id}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'partially_failed');
  assert.equal(res.body.reserve.status, 'failed');
  assert.match(res.body.error.message, /CIS reserve transfer failed/);
  assert.deepEqual(
    res.body.lines.map((l: { status: string }) => l.status),
    ['confirmed', 'confirmed'],
  );
  // The worker legs settled, so the week's workers are paid; only the reserve is left (0r).
  assert.deepEqual(Object.keys(mem.saved().paid_keys).sort(), ['w_a:2026-W49', 'w_b:2026-W49']);
  assert.equal(mem.saved().payruns[0]!.status, 'partially_failed');
});

test('§8 6: still processing stays pending, showing each signature as it appears', async () => {
  const run = storedRun('pending', { lines: 'processing', reserve: 'processing' });
  setup(run);
  pay.refreshRun = async (r) => ({
    ...r,
    lines: [
      { ...r.lines[0]!, status: 'processing' as const },
      { ...r.lines[1]!, status: 'confirmed' as const, signature: SIG_B },
    ],
  });
  const res = await api('GET', `payruns/${run.id}`);
  assert.equal(res.body.status, 'pending');
  assert.equal(res.body.lines[0].signature, undefined);
  assert.equal(res.body.lines[1].signature, SIG_B);
  assert.deepEqual(Object.keys(mem.saved().paid_keys), ['w_b:2026-W49']);
  assert.equal(mem.saved().payruns[0]!.status, 'pending');
});

test('§8 6: confirmed is never upgraded to finalized', async () => {
  const run = storedRun('pending', { lines: 'processing', reserve: 'processing' });
  setup(run);
  let refreshes = 0;
  pay.refreshRun = async (r) => {
    refreshes++;
    return {
      ...r,
      lines: [
        { ...r.lines[0]!, status: 'finalized' as const, signature: SIG_A },
        { ...r.lines[1]!, status: 'confirmed' as const, signature: SIG_B },
      ],
      reserve: { ...r.reserve, status: 'confirmed' as const, signature: SIG_R },
    };
  };
  const res = await api('GET', `payruns/${run.id}`);
  assert.equal(res.body.status, 'paid');
  assert.deepEqual(
    res.body.lines.map((l: { status: string }) => l.status),
    ['finalized', 'confirmed'],
  );
  assert.equal(res.body.reserve.status, 'confirmed');

  const stored = mem.saved().payruns[0]!;
  assert.deepEqual(
    stored.lines.map((l) => l.status),
    ['finalized', 'confirmed'],
  );
  assert.equal(stored.reserve.status, 'confirmed');
  assert.equal((await api('GET', `payslips/w_a/${W49}`)).body.status, 'finalized');
  assert.equal((await api('GET', `payslips/w_b/${W49}`)).body.status, 'confirmed');

  // A paid run is read from the store, not refreshed into anything else.
  const again = await api('GET', `payruns/${run.id}`);
  assert.equal(again.body.lines[1].status, 'confirmed');
  assert.equal(refreshes, 1);
});
