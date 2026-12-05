// Synthetic fixtures shaped from SDP's devnet OpenAPI document, not recorded live responses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, createClient, operationKey } from '../../src/payments/client.ts';
import { createInvoice, invoiceStatus } from '../../src/payments/invoices.ts';
import {
  estimatePayout,
  executePayout,
  getPayout,
  preparePayout,
} from '../../src/payments/payouts.ts';
import { registerRecipient } from '../../src/payments/recipients.ts';
import {
  activateSubscription,
  cancelSubscription,
  collectSubscription,
  createSubscription,
} from '../../src/payments/subscriptions.ts';
import { decodeTransfer, getTransfer, sendPayment } from '../../src/payments/transfers.ts';
import { USDC_MINT } from '../../src/payments/values.ts';
import { balance, createWallet, getWallet } from '../../src/payments/wallets.ts';
import { inspectTransaction } from '../../src/solana/transactions.ts';

const owner = 'So11111111111111111111111111111111111111112';
const payee = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
const reference = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const sig = '1'.repeat(64);
const wallet = { custodyId: 'cwlt_1', providerId: 'privy_abc', address: owner, canExecute: true };
const payeeIds = { counterpartyId: 'cp1', counterpartyAccountId: 'acct1', destination: payee };

interface Call {
  route: string;
  body: unknown;
  key: string | null;
}
function server(routes: Record<string, unknown>) {
  const calls: Call[] = [];
  const client = createClient('test-key', async (url, init) => {
    const route = `${init?.method} ${new URL(String(url)).pathname}`;
    calls.push({
      route,
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
      key: new Headers(init?.headers).get('Idempotency-Key'),
    });
    if (!Object.hasOwn(routes, route)) throw new assert.AssertionError({ message: route });
    return new Response(JSON.stringify({ data: routes[route], meta: { requestId: 'req_test' } }));
  });
  return { client, calls, routes: () => calls.map((c) => c.route) };
}

const walletRecord = {
  id: wallet.custodyId,
  walletId: wallet.providerId,
  publicKey: owner,
  isRuntimeExecutionAllowed: true,
  status: 'active',
  label: null,
  purpose: 'transfer',
};
const accountRecord = {
  id: 'acct1',
  counterpartyId: 'cp1',
  accountKind: 'crypto_wallet',
  status: 'active',
  details: { network: 'solana', address: payee },
};
const accountRoute = 'GET /v1/counterparties/cp1/accounts/acct1';
const transferRecord = {
  id: 'xfr1',
  status: 'processing',
  signature: sig,
  source: owner,
  destination: payee,
  token: USDC_MINT,
  amount: '0.1',
};

test('wallet listing keeps custody and provider identifiers apart', async () => {
  const api = server({ 'GET /v1/wallets': { wallets: [walletRecord] } });
  assert.deepEqual(await getWallet(api.client, wallet.custodyId), wallet);
  await assert.rejects(getWallet(api.client, wallet.providerId), /Wallet not found/);
});

test('balance reads by provider ID and counts only public six-decimal USDC', async () => {
  const route = `GET /v1/payments/wallets/${wallet.providerId}/balances`;
  const usdc = { token: 'USDC', mint: USDC_MINT, amount: '1500000', decimals: 6 };
  const sol = { token: 'SOL', mint: owner, amount: '9', decimals: 9 };
  const read = (changes: object, balances: object[] = [sol, usdc]) =>
    balance(
      server({
        [route]: {
          walletBalances: { walletId: wallet.providerId, address: owner, balances, ...changes },
        },
      }).client,
      wallet,
    );
  assert.equal(await read({}), 1_500_000n);
  assert.equal(await read({}, [sol]), 0n);
  await assert.rejects(read({ address: payee }), /identity mismatch/);
  await assert.rejects(read({}, [{ ...usdc, decimals: 9 }]), /Unexpected USDC/);
  await assert.rejects(read({}, [{ ...usdc, confidential: true }]), /Unexpected USDC/);
});

test('wallet creation sends a keyed request for an allowed provider only', async () => {
  const api = server({ 'POST /v1/wallets': { wallet: walletRecord } });
  await createWallet(api.client, 'prj1', 'privy', 'ref1');
  assert.deepEqual(api.calls[0], {
    route: 'POST /v1/wallets',
    body: { provider: 'privy', label: 'Alfrd ref1', purpose: 'transfer' },
    key: operationKey('wallet', 'prj1', 'ref1'),
  });
  await assert.rejects(createWallet(api.client, 'prj1', 'local', 'ref1'), /Choose configured/);
  assert.equal(api.calls.length, 1);
});

test('recipient registration creates contact then account under separate keys', async () => {
  const routes = {
    'POST /v1/counterparties': {
      counterparty: { id: 'cp1', externalId: 'ref1', status: 'active' },
    },
    'POST /v1/counterparties/cp1/accounts': { account: accountRecord },
  };
  const api = server(routes);
  assert.deepEqual(await registerRecipient(api.client, 'prj1', 'ref1', payee), payeeIds);
  assert.deepEqual(api.routes(), Object.keys(routes));
  assert.notEqual(api.calls[0]?.key, api.calls[1]?.key);
  await assert.rejects(registerRecipient(api.client, 'prj1', 'ref1', owner), /Recipient mismatch/);
});

test('single transfer uses the execute route and accepts a processing result', async () => {
  const api = server({ 'POST /v1/payments/transfers/execute': { transfer: transferRecord } });
  const input = { reference: 'demo1', destination: payee, amount: '0.1' };
  assert.deepEqual(await sendPayment(api.client, wallet, input), {
    id: 'xfr1',
    status: 'processing',
    signature: sig,
    error: null,
  });
  assert.deepEqual(api.calls, [
    {
      route: 'POST /v1/payments/transfers/execute',
      body: {
        sourceCustodyWalletId: wallet.custodyId,
        destination: payee,
        token: USDC_MINT,
        amount: '0.100000',
        memo: 'demo1',
      },
      key: operationKey('transfer', wallet.custodyId, 'demo1'),
    },
  ]);
});

test('transfer decoding accepts current finality states and refuses unknown ones', () => {
  assert.equal(decodeTransfer({ ...transferRecord, status: 'finalized' }).status, 'finalized');
  assert.throws(
    () => decodeTransfer({ ...transferRecord, status: 'settled' }),
    /Unrecognised status/,
  );
});

test('a transfer response that differs from the request is rejected', async () => {
  const api = server({
    'POST /v1/payments/transfers/execute': { transfer: { ...transferRecord, amount: '0.2' } },
    'GET /v1/payments/transfers/xfr2': { transfer: transferRecord },
  });
  const input = { reference: 'demo1', destination: payee, amount: '0.1' };
  await assert.rejects(sendPayment(api.client, wallet, input), /differs from request/);
  await assert.rejects(getTransfer(api.client, 'xfr2'), /identity mismatch/);
});

const plan = () =>
  preparePayout(wallet, {
    reference: 'run1',
    recipients: [{ ...payeeIds, reference: 'row1', amount: '0.1' }],
  });
const estimate = {
  recipientCount: 1,
  transactionCount: 1,
  estimatedFees: { sponsored: false },
  warnings: [],
};
const batchData = (status: string, rowStatus: string) => ({
  batch: { id: 'batch1', externalId: 'run1', sourceCustodyWalletId: wallet.custodyId, status },
  recipients: [
    {
      id: 'rcpt1',
      externalId: 'row1',
      counterpartyAccountId: 'acct1',
      destination: payee,
      amount: '0.1',
      status: rowStatus,
      transferId: null,
      error: null,
    },
  ],
  transfers: [],
});

test('payout checks recipients and estimates before the execute route', async () => {
  const api = server({
    [accountRoute]: { account: accountRecord },
    'POST /v1/payments/transfer-batches/estimate': { estimate },
    'POST /v1/payments/transfer-batches/execute': batchData('processing', 'processing'),
  });
  await executePayout(api.client, plan());
  assert.deepEqual(api.routes(), [
    accountRoute,
    'POST /v1/payments/transfer-batches/estimate',
    'POST /v1/payments/transfer-batches/execute',
  ]);
  assert.equal(api.calls[1]?.key, null);
  assert.equal(api.calls[2]?.key, operationKey('payout', wallet.custodyId, 'run1'));
  assert.deepEqual(api.calls[2]?.body, plan().body);
});

test('estimate warnings block execution', async () => {
  const api = server({
    [accountRoute]: { account: accountRecord },
    'POST /v1/payments/transfer-batches/estimate': {
      estimate: { ...estimate, warnings: [{ code: 'AMOUNT_BELOW_RENT_MINIMUM' }] },
    },
  });
  await assert.rejects(executePayout(api.client, plan()), /warnings/);
  assert.equal(api.calls.length, 2);
});

test('partial payout failure is reported per recipient', async () => {
  const api = server({
    'GET /v1/payments/transfer-batches/batch1': batchData('partially_failed', 'failed'),
  });
  const batch = await getPayout(api.client, 'batch1');
  assert.equal(batch.status, 'partially_failed');
  assert.deepEqual(
    batch.recipients.map((r) => [r.reference, r.status]),
    [['row1', 'failed']],
  );
});

test('unrecognised batch or recipient status is refused', async () => {
  for (const data of [batchData('settled', 'failed'), batchData('confirmed', 'settled')]) {
    const api = server({ 'GET /v1/payments/transfer-batches/batch1': data });
    await assert.rejects(getPayout(api.client, 'batch1'), /Unrecognised status/);
  }
});

const invoiceRecord = {
  id: 'preq1',
  walletId: wallet.providerId,
  destinationAddress: owner,
  reference,
  token: USDC_MINT,
  amount: '0.1',
  status: 'awaiting_payment',
  expiresAt: '2099-01-01T00:00:00.000Z',
  fulfilledByTransferId: null,
  paidLate: false,
};

test('paid invoice reports its transfer and an expired one has none', async () => {
  const paid = server({
    'GET /v1/payments/requests/preq1': {
      ...invoiceRecord,
      status: 'paid',
      fulfilledByTransferId: 'xfr1',
    },
    'GET /v1/payments/transfers/xfr1': { transfer: transferRecord },
  });
  const result = await invoiceStatus(paid.client, 'preq1');
  assert.equal(result.invoice.status, 'paid');
  assert.equal(result.transfer?.signature, sig);

  const expired = server({
    'GET /v1/payments/requests/preq1': { ...invoiceRecord, status: 'expired' },
  });
  assert.equal((await invoiceStatus(expired.client, 'preq1')).transfer, null);
  assert.equal(expired.calls.length, 1);
});

test('invoice creation rejects a past expiry and an unsafe link token', async () => {
  const api = server({
    'POST /v1/payments/requests': { ...invoiceRecord, publicToken: '../dashboard' },
  });
  const input = { reference: 'inv1', amount: '0.1', expiresAt: invoiceRecord.expiresAt };
  await assert.rejects(
    createInvoice(api.client, wallet, { ...input, expiresAt: '2000-01-01T00:00:00Z' }),
    /future/,
  );
  assert.equal(api.calls.length, 0);
  await assert.rejects(createInvoice(api.client, wallet, input), /payment link token/);
});

const PATH = '/v1/payments/recurring-payments';
const updatedAt = '2026-12-01T12:00:00.000Z';
const schedule = (status: string, nextCollectionDueAt: string | null = null) => ({
  id: 'prp1',
  sourceCustodyWalletId: wallet.custodyId,
  counterpartyId: 'cp1',
  counterpartyAccountId: 'acct1',
  destinationAddress: payee,
  token: USDC_MINT,
  amount: '0.1',
  periodHours: 24,
  updatedAt,
  nextCollectionDueAt,
  authorizationSignature: null,
  planCreationSignature: null,
  status,
});

test('subscription creation stores terms without activating', async () => {
  const api = server({
    [accountRoute]: { account: accountRecord },
    [`POST ${PATH}`]: { recurringPayment: schedule('pending_activation') },
  });
  const input = { reference: 'sub1', recipient: payeeIds, amount: '0.1', periodHours: 24 };
  await createSubscription(api.client, wallet, input);
  assert.deepEqual(api.routes(), [accountRoute, `POST ${PATH}`]);
});

test('activation sends the reviewed version', async () => {
  const api = server({
    [`GET ${PATH}/prp1`]: { recurringPayment: schedule('pending_activation') },
    [accountRoute]: { account: accountRecord },
    [`POST ${PATH}/prp1/activate`]: { recurringPayment: schedule('active') },
  });
  await activateSubscription(api.client, 'prp1', updatedAt, 'act1');
  assert.deepEqual(api.calls.at(-1), {
    route: `POST ${PATH}/prp1/activate`,
    body: { expectedUpdatedAt: updatedAt },
    key: operationKey('activate', 'prp1', 'act1'),
  });
});

test('collection requires a due schedule and returns the linked transfer', async () => {
  const early = server({
    [`GET ${PATH}/prp1`]: { recurringPayment: schedule('active', '2099-01-01T00:00:00Z') },
  });
  await assert.rejects(collectSubscription(early.client, 'prp1', updatedAt, 'col1'), /due/);
  assert.equal(early.calls.length, 1);

  const due = server({
    [`GET ${PATH}/prp1`]: { recurringPayment: schedule('active', '2000-01-01T00:00:00Z') },
    [accountRoute]: { account: accountRecord },
    [`POST ${PATH}/prp1/collect`]: {
      recurringPayment: schedule('active', '2099-01-01T00:00:00Z'),
      transfer: transferRecord,
      collectionAttempt: { id: 'attempt1' },
    },
  });
  const result = await collectSubscription(due.client, 'prp1', updatedAt, 'col1');
  assert.equal(result.transfer.signature, sig);
  assert.equal(result.attempt, 'attempt1');
  assert.equal(due.calls.at(-1)?.body, undefined);
});

test('cancellation reports token approval and does not repeat', async () => {
  const api = server({
    [`GET ${PATH}/prp1`]: { recurringPayment: schedule('active') },
    [`POST ${PATH}/prp1/cancel`]: {
      recurringPayment: schedule('canceled'),
      tokenApproval: { status: 'revoking' },
    },
  });
  assert.equal((await cancelSubscription(api.client, 'prp1', 'end1')).approval, 'revoking');
  const done = server({ [`GET ${PATH}/prp1`]: { recurringPayment: schedule('canceled') } });
  await cancelSubscription(done.client, 'prp1', 'end1');
  assert.equal(done.calls.length, 1);
});

test('HTTP errors keep the code, flag unknown writes and are sent once', async () => {
  const cases = [
    [401, 'UNAUTHORIZED'],
    [403, 'INSUFFICIENT_PERMISSIONS'],
    [409, 'CONFLICT'],
    [422, 'CUSTODY_POLICY_REFUSED'],
    [429, 'RATE_LIMITED'],
    [503, 'SERVICE_UNAVAILABLE'],
  ] as const;
  for (const [status, code] of cases) {
    let calls = 0;
    const client = createClient('test-key', async () => {
      calls++;
      return new Response(JSON.stringify({ error: { code, message: 'detail' } }), { status });
    });
    const expect = (unknown: boolean) => (e: unknown) =>
      e instanceof ApiError &&
      e.status === status &&
      e.message === `${status} ${code}` &&
      e.outcomeUnknown === unknown;
    await assert.rejects(client.post('/v1/payments/transfers/execute', {}, 'k'), expect(true));
    await assert.rejects(client.get('/v1/wallets'), expect(false));
    assert.equal(calls, 2);
  }
});

test('oversized, non-JSON and timed-out responses leave a write outcome unknown', async () => {
  const failures: [() => Promise<Response>, number | null][] = [
    [async () => new Response(`{"data":"${'x'.repeat(2_000_000)}"}`), 200],
    [async () => new Response('<html>Too many requests</html>', { status: 429 }), 429],
    [async () => new Response(null, { status: 502 }), 502],
    [async () => Promise.reject(new DOMException('deadline', 'TimeoutError')), null],
  ];
  for (const [respond, status] of failures) {
    const client = createClient('test-key', async (_url, init) => {
      assert.ok(init?.signal instanceof AbortSignal);
      return respond();
    });
    await assert.rejects(
      client.post('/v1/payments/transfer-batches/execute', {}, 'k'),
      (e) => e instanceof ApiError && e.status === status && e.outcomeUnknown,
    );
  }
});

test('a failed estimate is not reported as an unknown write', async () => {
  const client = createClient('test-key', async () => Promise.reject(new Error('offline')));
  await assert.rejects(
    estimatePayout(client, plan()),
    (e) => e instanceof ApiError && !e.outcomeUnknown,
  );
});

test('RPC inspection reports failure, short credit and rejects bad evidence', async () => {
  const token = (amount: string) => ({
    mint: USDC_MINT,
    owner: payee,
    uiTokenAmount: { amount, decimals: 6 },
  });
  const rpc = (body: unknown) => async () => new Response(JSON.stringify(body));
  const tx = (meta: object, signature = sig) => ({
    id: 1,
    result: { transaction: { signatures: [signature], message: { accountKeys: [] } }, meta },
  });
  const expected = { destination: payee, amount: '1' };

  const failed = await inspectTransaction(sig, expected, rpc(tx({ err: { code: 1 } })));
  assert.equal(failed.status, 'finalized-failed');
  assert.ok(!('exactNetCredit' in failed));

  const debit = await inspectTransaction(
    sig,
    expected,
    rpc(tx({ err: null, preTokenBalances: [token('2')], postTokenBalances: [token('1')] })),
  );
  assert.ok('exactNetCredit' in debit && !debit.exactNetCredit);
  assert.equal(debit.recipientNetCredit, '-0.000001');

  await assert.rejects(
    inspectTransaction(sig, undefined, rpc({ id: 1, error: { code: -32005 } })),
    /RPC rejected/,
  );
  await assert.rejects(
    inspectTransaction(sig, undefined, rpc(tx({ err: null }, '2'.repeat(64)))),
    /Unexpected RPC transaction/,
  );
});
