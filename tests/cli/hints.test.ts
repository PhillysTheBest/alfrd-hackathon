import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, createClient } from '../../src/payments/client.ts';
import { hint, nextStep } from '../../tools/cli/hints.ts';

async function failure(status: number, error: unknown): Promise<ApiError> {
  const client = createClient(
    'test-key',
    async () => new Response(JSON.stringify({ error }), { status }),
  );
  try {
    await client.get('/v1/wallets');
  } catch (e) {
    if (e instanceof ApiError) return e;
  }
  throw new Error('Expected an API error');
}

test('a missing permission names the dashboard checkbox', async () => {
  const error = await failure(403, {
    code: 'INSUFFICIENT_PERMISSIONS',
    details: { action: 'transfer_batches.execute' },
  });
  assert.match(hint(error) ?? '', /"execute" for "transfer batches"/);
});

test('a wallet outside the key scope points to Access', async () => {
  const error = await failure(403, {
    code: 'FORBIDDEN',
    details: { reason: 'wallet_out_of_scope' },
  });
  assert.match(hint(error) ?? '', /under Access/);
});

test('free-form error text is dropped from error details', async () => {
  const error = await failure(403, {
    code: 'secret value',
    message: 'test-key',
    details: { action: 'test-key', reason: 'Echoed test-key' },
  });
  assert.deepEqual(error.detail, {});
  assert.equal(error.message, '403 API_ERROR');
});

test('setup check advises the first unmet step', () => {
  const wallet = {
    custodyId: 'cwlt_1',
    providerId: 'privy_1',
    address: 'So11111111111111111111111111111111111111112',
    canExecute: true,
    usdc: 1n,
  };
  assert.match(nextStep(undefined, []), /no wallets/);
  assert.match(nextStep(undefined, [wallet]), /Set SDP_WALLET_ID/);
  assert.match(nextStep('privy_1', [wallet]), /not providerId/);
  assert.match(nextStep('cwlt_1', [{ ...wallet, canExecute: false }]), /cannot send/);
  assert.match(nextStep('cwlt_1', [{ ...wallet, usdc: 0n }]), /faucet\.circle\.com/);
  assert.match(nextStep('cwlt_1', [wallet]), /^Ready/);
});
