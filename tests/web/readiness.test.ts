import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, type Client } from '../../src/payments/client.ts';
import { USDC_MINT } from '../../src/payments/values.ts';
import { checkReadiness, type Setup } from '../../examples/alfrd-kit/readiness.ts';

const owner = 'So11111111111111111111111111111111111111112';
const SECRET = 'sf_super-secret-key';
const apiWallet = (canExecute = true) => ({
  id: 'cwlt_1',
  walletId: 'privy_1',
  publicKey: owner,
  isRuntimeExecutionAllowed: canExecute,
});

function fake(options: { wallets?: unknown[]; usdc?: string; listError?: Error } = {}) {
  const calls: string[] = [];
  const client: Client = {
    async get(path) {
      calls.push(`GET ${path}`);
      if (path === '/v1/wallets') {
        if (options.listError) throw options.listError;
        return { wallets: options.wallets ?? [apiWallet()] };
      }
      return {
        walletBalances: {
          walletId: 'privy_1',
          address: owner,
          balances: [{ mint: USDC_MINT, decimals: 6, amount: options.usdc ?? '2500000' }],
        },
      };
    },
    async post(path) {
      calls.push(`POST ${path}`);
      throw new Error('readiness must never write');
    },
  };
  return { client, calls };
}
const setup: Setup = { hasApiKey: true, hasProjectId: true, walletId: 'cwlt_1' };

test('without a key, readiness reports missing configuration and calls nothing', async () => {
  const result = await checkReadiness(undefined, { ...setup, hasApiKey: false });
  assert.equal(result.state, 'configuration_missing');
  assert.equal(result.restartRequired, true);
  assert.ok(result.commands.includes('npm run setup -- check'));
});

test('each failure maps to one named state', async () => {
  const cases: [string, Parameters<typeof fake>[0], Partial<Setup>][] = [
    ['invalid_credentials', { listError: new ApiError('no', 401, false) }, {}],
    ['insufficient_permissions', { listError: new ApiError('no', 403, false) }, {}],
    ['network_unavailable', { listError: new ApiError('down', null, true) }, {}],
    ['provider_unavailable', { listError: new ApiError('boom', 500, true) }, {}],
    ['wallet_not_selected', {}, { walletId: null }],
    ['wallet_inaccessible', {}, { walletId: 'cwlt_other' }],
    ['wallet_inaccessible', {}, { walletId: 'privy_1' }],
    ['wallet_execution_unavailable', { wallets: [apiWallet(false)] }, {}],
    ['insufficient_funds', { usdc: '0' }, {}],
    ['ready', {}, {}],
  ];
  for (const [state, options, override] of cases) {
    const { client } = fake(options);
    const result = await checkReadiness(client, { ...setup, ...override });
    assert.equal(result.state, state);
  }
});

test('readiness only reads, reports permissions as unverified and never echoes secrets', async () => {
  const { client, calls } = fake();
  const result = await checkReadiness(client, setup);
  assert.ok(calls.every((c) => c.startsWith('GET ')));
  assert.equal(result.wallet?.usdc, '2.500000');
  const unverified = result.checks.filter((c) => c.status === 'unverified');
  assert.ok(unverified.length >= 5);
  assert.ok(unverified.every((c) => c.id.startsWith('permission_')));
  assert.ok(!JSON.stringify(result).includes(SECRET));
});

test('the wallet list is the only data exposed when the wallet is not selected', async () => {
  const { client } = fake();
  const result = await checkReadiness(client, { ...setup, walletId: null });
  assert.deepEqual(result.visibleWallets, [{ custodyId: 'cwlt_1', address: owner }]);
  assert.equal(result.wallet, null);
});
