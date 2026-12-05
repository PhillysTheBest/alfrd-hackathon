import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, createClient, operationKey, type Client } from '../../src/payments/client.ts';
import { address, units, formatUnits, demoAmount, USDC_MINT } from '../../src/payments/values.ts';
import { preparePayout, executePayout } from '../../src/payments/payouts.ts';
import { createInvoice } from '../../src/payments/invoices.ts';
import { activateSubscription } from '../../src/payments/subscriptions.ts';
import { inspectTransaction } from '../../src/solana/transactions.ts';
const owner = 'So11111111111111111111111111111111111111112';
const destination = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
const sig = '1'.repeat(64);
const wallet = {
  custodyId: 'cwlt_test',
  providerId: 'provider_test',
  address: owner,
  canExecute: true,
};
const row = {
  reference: 'row1',
  counterpartyId: 'cp1',
  counterpartyAccountId: 'acct1',
  destination,
  amount: '0.10',
};
const input = { reference: 'run1', recipients: [row] };
const response = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200 });

test('exact amount conversion and bounds', () => {
  assert.equal(units('0.1') + units('0.2'), units('0.3'));
  assert.equal(formatUnits(units('1.000001')), '1.000001');
  for (const v of ['1e-6', '-1', '0.0000001', 'Infinity', '0', '100.000001'])
    assert.throws(() => demoAmount(v));
  assert.throws(() => units(1));
});
test('addresses decode to exactly 32 bytes', () => {
  assert.equal(address(destination), destination);
  assert.throws(() => address('0'.repeat(44)));
  assert.throws(() => address('1'.repeat(33)));
});
test('operation keys survive process restart and separate actions', () => {
  assert.equal(operationKey('invoice', 'wallet', 'ref'), operationKey('invoice', 'wallet', 'ref'));
  assert.notEqual(
    operationKey('invoice', 'wallet', 'ref'),
    operationKey('payout', 'wallet', 'ref'),
  );
});
test('client uses fixed devnet origin and stable idempotency header', async () => {
  const c = createClient('secret-test', async (url, init) => {
    assert.equal(url, 'https://sdp-api-devnet.solana.com/v1/payments/transfers/execute');
    assert.equal(new Headers(init?.headers).get('Idempotency-Key'), 'key1');
    assert.equal(init?.redirect, 'error');
    return response({ transfer: 'test' });
  });
  assert.deepEqual(await c.post('/v1/payments/transfers/execute', {}, 'key1'), {
    transfer: 'test',
  });
  await assert.rejects(c.get('//evil.example'), /Invalid API path/);
});
test('ambiguous writes are never retried or leak upstream response', async () => {
  let calls = 0;
  const c = createClient('secret-test', async () => {
    calls++;
    return new Response('{"error":{"code":"FAILED","message":"secret-test"}}', { status: 503 });
  });
  await assert.rejects(
    c.post('/v1/payments/transfers/execute', {}, 'key1'),
    (e) => e instanceof ApiError && e.outcomeUnknown && !e.message.includes('secret-test'),
  );
  assert.equal(calls, 1);
});
test('invalid success envelope is not treated as success', async () => {
  const c = createClient('test', async () => new Response('{}'));
  await assert.rejects(c.get('/v1/wallets'), /missing data/);
});
test('batch rejects duplicate recipients and cap violations', () => {
  assert.equal(preparePayout(wallet, input).total, '0.100000');
  assert.throws(() => preparePayout(wallet, { ...input, recipients: [row, row] }));
  assert.throws(() => preparePayout(wallet, { ...input, recipients: [{ ...row, amount: '101' }] }));
});
test('batch fails before mutation on recipient drift', async () => {
  const client: Client = {
    get: async () => ({
      account: {
        id: 'acct1',
        counterpartyId: 'cp1',
        status: 'active',
        accountKind: 'crypto_wallet',
        details: { network: 'solana', address: owner },
      },
    }),
    post: async () => assert.fail('must not post'),
  };
  await assert.rejects(executePayout(client, preparePayout(wallet, input)), /Recipient changed/);
});
test('invoice uses provider wallet identifier and fixed mint', async () => {
  const expiry = '2099-01-01T00:00:00.000Z';
  const client: Client = {
    get: async () => assert.fail(),
    post: async (path, body, key) => {
      assert.equal(path, '/v1/payments/requests');
      assert.ok(key);
      assert.deepEqual(body, {
        walletId: wallet.providerId,
        token: USDC_MINT,
        amount: '1.000000',
        expiresAt: expiry,
      });
      return {
        id: 'preq1',
        walletId: wallet.providerId,
        destinationAddress: owner,
        reference: destination,
        token: USDC_MINT,
        amount: '1.0',
        expiresAt: expiry,
        status: 'awaiting_payment',
        fulfilledByTransferId: null,
        paidLate: false,
        publicToken: 'test-token',
      };
    },
  };
  const r = await createInvoice(client, wallet, {
    reference: 'inv1',
    amount: '1',
    expiresAt: expiry,
  });
  assert.equal(r.paymentUrl, 'https://platform-devnet.solana.com/pay/test-token');
});
test('stale subscription approval cannot activate', async () => {
  const client: Client = {
    get: async () => ({
      recurringPayment: {
        id: 'prp1',
        sourceCustodyWalletId: wallet.custodyId,
        counterpartyId: 'cp1',
        counterpartyAccountId: 'acct1',
        destinationAddress: destination,
        token: USDC_MINT,
        amount: '1',
        periodHours: 24,
        updatedAt: '2026-12-01T12:00:00Z',
        nextCollectionDueAt: null,
        authorizationSignature: null,
        planCreationSignature: null,
        status: 'pending_activation',
      },
    }),
    post: async () => assert.fail('no activation'),
  };
  await assert.rejects(
    activateSubscription(client, 'prp1', '2026-12-01T11:00:00Z', 'activation1'),
    /Review current/,
  );
});
test('null RPC result does not prove failure or success', async () => {
  const r = await inspectTransaction(
    sig,
    undefined,
    async () => new Response(JSON.stringify({ id: 1, result: null })),
  );
  assert.equal(r.status, 'not-finalized-or-unavailable');
});
test('transaction inspection distinguishes net credit from reference presence', async () => {
  const result = {
    transaction: { signatures: [sig], message: { accountKeys: [{ pubkey: destination }] } },
    meta: {
      err: null,
      preTokenBalances: [],
      postTokenBalances: [
        { mint: USDC_MINT, owner, uiTokenAmount: { amount: '1000000', decimals: 6 } },
      ],
    },
  };
  const r = await inspectTransaction(
    sig,
    { destination: owner, amount: '1', reference: destination },
    async () => new Response(JSON.stringify({ id: 1, result })),
  );
  assert.ok('exactNetCredit' in r && r.exactNetCredit && r.referencePresent);
});
