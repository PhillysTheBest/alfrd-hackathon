import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, createClient } from '../../src/payments/client.ts';
import { getPayout } from '../../src/payments/payouts.ts';
import { cancelSubscription, getSubscription } from '../../src/payments/subscriptions.ts';
import { getTransfer } from '../../src/payments/transfers.ts';
import { date, note, periodHours, USDC_MINT } from '../../src/payments/values.ts';
import { inspectTransaction } from '../../src/solana/transactions.ts';
import { approved, chainEvidence, commandLine } from '../../tools/cli/common.ts';
import { hint } from '../../tools/cli/hints.ts';

const payee = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
const sig = '1'.repeat(64);
const PATH = '/v1/payments/recurring-payments';
const answer = (data: unknown) =>
  createClient('test-key', async () => new Response(JSON.stringify({ data })));

test('timestamps must name a real date and time', () => {
  for (const valid of ['2028-02-29T00:00:00Z', '2027-12-31T23:59:59.5+14:00'])
    assert.equal(date(valid), valid);
  for (const invalid of [
    '2027-02-29T00:00:00Z',
    '2027-04-31T00:00:00Z',
    '2027-13-01T00:00:00Z',
    '2027-01-00T00:00:00Z',
    '2027-01-01T24:00:00Z',
    '2027-01-01',
  ])
    assert.throws(() => date(invalid), /Expected ISO timestamp/, invalid);
});

test('billing periods are whole hours within a year', () => {
  assert.equal(periodHours(24), 24);
  for (const v of [0, 1.5, 8761, '24', undefined]) assert.throws(() => periodHours(v), /billing/);
});

test('record text is made safe to print', () => {
  assert.equal(note('not enough\u001b[2J funds\r\n'), 'not enough [2J funds');
  assert.equal(note('x'.repeat(500))?.length, 300);
  for (const v of [null, undefined, 7, '\n']) assert.equal(note(v), null);
});

test('the execute flag is never mistaken for a value', () => {
  assert.deepEqual(commandLine('usage', 3, ['a', '--execute', 'b']), {
    args: ['a', 'b'],
    execute: true,
  });
  assert.deepEqual(commandLine('usage', 3, ['recipient', 'ref', '--execute']).args, [
    'recipient',
    'ref',
  ]);
  assert.equal(commandLine('usage', 1, ['a']).execute, false);
  assert.throws(() => commandLine('usage', 1, ['a', '--excute']), /Unknown option/);
  assert.throws(() => commandLine('usage', 1, ['a', '--execute=false']));
  assert.throws(() => commandLine('usage', 1, ['a', 'b']), /usage/);
  assert.equal(approved(true), true);
});

test('a failed transfer and payout recipient keep their reason', async () => {
  const transfer = {
    id: 'xfr1',
    status: 'failed',
    signature: null,
    error: 'The wallet does not have enough funds',
  };
  assert.deepEqual(await getTransfer(answer({ transfer }), 'xfr1'), transfer);
  const batch = await getPayout(
    answer({
      batch: { id: 'batch1', externalId: 'run1', sourceCustodyWalletId: 'w1', status: 'failed' },
      recipients: [
        {
          id: 'r1',
          externalId: 'row1',
          counterpartyAccountId: 'acct1',
          destination: payee,
          amount: '1',
          status: 'failed',
          transferId: 'xfr1',
          error: transfer.error,
        },
      ],
      transfers: [transfer],
    }),
    'batch1',
  );
  assert.equal(batch.recipients[0]?.error, transfer.error);
});

const recurringPayment = (status: string, pausedReason: string | null = null) => ({
  id: 'prp1',
  sourceCustodyWalletId: 'w1',
  counterpartyId: 'cp1',
  counterpartyAccountId: 'acct1',
  destinationAddress: payee,
  token: USDC_MINT,
  amount: '1',
  periodHours: 24,
  updatedAt: '2026-12-01T12:00:00.000Z',
  nextCollectionDueAt: null,
  authorizationSignature: null,
  planCreationSignature: null,
  pausedReason,
  status,
});

test('subscription status reports pause reason and token approval', async () => {
  const paused = await getSubscription(
    answer({ recurringPayment: recurringPayment('paused', 'custody_policy_refused') }),
    'prp1',
  );
  assert.equal(paused.pausedReason, 'custody_policy_refused');
  assert.equal(paused.tokenApproval, null);
  const canceled = {
    recurringPayment: recurringPayment('canceled'),
    tokenApproval: { status: 'kept' },
  };
  assert.equal((await getSubscription(answer(canceled), 'prp1')).tokenApproval, 'kept');
  assert.equal((await cancelSubscription(answer(canceled), 'prp1', 'end1')).approval, 'kept');
});

test('a subscription that was never activated can be canceled', async () => {
  const routes: string[] = [];
  const client = createClient('test-key', async (url, init) => {
    routes.push(`${init?.method} ${new URL(String(url)).pathname}`);
    const status = init?.method === 'GET' ? 'pending_activation' : 'canceled';
    return new Response(JSON.stringify({ data: { recurringPayment: recurringPayment(status) } }));
  });
  const result = await cancelSubscription(client, 'prp1', 'end1');
  assert.equal(result.schedule.status, 'canceled');
  assert.equal(result.approval, 'unknown');
  assert.deepEqual(routes, [`GET ${PATH}/prp1`, `POST ${PATH}/prp1/cancel`]);
  await assert.rejects(
    cancelSubscription(
      answer({ recurringPayment: recurringPayment('activating') }),
      'prp1',
      'end1',
    ),
    /activating/,
  );
});

async function refusal(status: number, error: unknown, headers?: Record<string, string>) {
  const client = createClient(
    'test-key',
    async () => new Response(JSON.stringify({ error }), { status, headers: headers ?? {} }),
  );
  try {
    await client.post('/v1/payments/transfer-batches/execute', {}, 'k');
  } catch (e) {
    if (e instanceof ApiError) return hint(e) ?? '';
  }
  throw new Error('Expected an API error');
}

test('retry refusals say what to check next', async () => {
  assert.match(
    await refusal(409, { code: 'TRANSFER_BATCH_RUN_EXISTS', details: { batchId: 'batch_9' } }),
    /payouts:cli -- status batch_9/,
  );
  assert.match(await refusal(429, { code: 'RATE_LIMITED' }, { 'Retry-After': '12' }), /12 seconds/);
  assert.match(await refusal(409, { code: 'IDEMPOTENCY_KEY_IN_FLIGHT' }), /same reference/);
  assert.match(await refusal(422, { code: 'IDEMPOTENCY_KEY_REUSED' }), /Check the original/);
  assert.equal(await refusal(400, { code: 'constructor' }), '');
  assert.equal(await refusal(400, { code: 'BAD_REQUEST' }), '');
});

test('inspection rejects bad expectations before any request', async () => {
  const never = async () => assert.fail('must not fetch');
  for (const expected of [
    { destination: 'nope', amount: '1' },
    { destination: payee, amount: 'one' },
    { destination: payee, amount: '1', reference: 'nope' },
  ])
    await assert.rejects(inspectTransaction(sig, expected, never));
});

test('an unavailable RPC is reported without failing the command', async () => {
  const result = await chainEvidence(
    sig,
    undefined,
    async () => new Response('busy', { status: 429 }),
  );
  assert.equal(result.status, 'check-unavailable');
  assert.ok('reason' in result && result.reason === 'RPC HTTP 429');
});
