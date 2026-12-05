import { ApiError, type Client } from '../../src/payments/client.ts';
import { balance, wallets as listWallets, type Wallet } from '../../src/payments/wallets.ts';
import { formatUnits } from '../../src/payments/values.ts';

export type ReadinessState =
  | 'configuration_missing'
  | 'invalid_credentials'
  | 'wallet_not_selected'
  | 'wallet_inaccessible'
  | 'insufficient_permissions'
  | 'wallet_execution_unavailable'
  | 'insufficient_funds'
  | 'provider_unavailable'
  | 'network_unavailable'
  | 'ready';

export interface Setup {
  hasApiKey: boolean;
  hasProjectId: boolean;
  walletId: string | null;
}
export interface Check {
  id: string;
  label: string;
  status: 'ok' | 'fail' | 'unverified' | 'skipped';
  detail: string;
}
export interface Readiness {
  state: ReadinessState;
  summary: string;
  restartRequired: boolean;
  network: 'devnet';
  wallet: { address: string; usdc: string } | null;
  visibleWallets: { custodyId: string; address: string }[];
  checks: Check[];
  commands: string[];
}

const UNVERIFIED: Check[] = [
  ['transfers', 'Transfers: Execute'],
  ['batches', 'Transfer batches: Execute'],
  ['counterparties', 'Counterparties: Manage and Execute'],
  ['payment_requests', 'Payment requests: Manage'],
  ['recurring', 'Recurring payments: Manage and Execute'],
].map(([id, label]) => ({
  id: `permission_${id}`,
  label: label ?? '',
  status: 'unverified',
  detail:
    'SDP reports a missing permission only when that action is attempted. Checking would mean changing state, so it is confirmed on first use.',
}));

const SUMMARY: Record<ReadinessState, string> = {
  configuration_missing: 'SDP is not configured yet.',
  invalid_credentials: 'SDP rejected the API key.',
  wallet_not_selected: 'No sending wallet is selected.',
  wallet_inaccessible: 'The selected wallet is not visible to this API key.',
  insufficient_permissions: 'The API key cannot read wallets.',
  wallet_execution_unavailable: 'The selected wallet cannot send.',
  insufficient_funds: 'The wallet holds no test USDC.',
  provider_unavailable: 'SDP did not give a usable answer.',
  network_unavailable: 'SDP could not be reached.',
  ready: 'Ready to preview and send test payments.',
};
const RESTART_STATES: ReadinessState[] = [
  'configuration_missing',
  'invalid_credentials',
  'wallet_not_selected',
  'wallet_inaccessible',
];

function failureState(error: unknown): ReadinessState {
  if (!(error instanceof ApiError)) return 'provider_unavailable';
  if (error.status === null) return 'network_unavailable';
  if (error.status === 401) return 'invalid_credentials';
  if (error.status === 403) return 'insufficient_permissions';
  return 'provider_unavailable';
}

const COMMANDS: Partial<Record<ReadinessState, string[]>> = {
  configuration_missing: ['cp .env.example .env', 'npm run setup -- check', 'npm run guide'],
  invalid_credentials: ['npm run setup -- check', 'npm run guide'],
  wallet_not_selected: ['npm run setup -- check', 'npm run guide'],
  wallet_inaccessible: ['npm run setup -- check', 'npm run guide'],
  insufficient_funds: ['npm run setup -- check'],
  ready: ['npm run quickstart -- demo-001 RECIPIENT_ADDRESS 0.10'],
};

// Read-only by construction: only GET requests, never an approval or execute route.
export async function checkReadiness(client: Client | undefined, setup: Setup): Promise<Readiness> {
  const checks: Check[] = [];
  let visibleWallets: Readiness['visibleWallets'] = [];
  let wallet: Readiness['wallet'] = null;
  const result = (state: ReadinessState): Readiness => ({
    state,
    summary: SUMMARY[state],
    restartRequired: RESTART_STATES.includes(state),
    network: 'devnet',
    wallet,
    visibleWallets,
    checks: [...checks, ...UNVERIFIED],
    commands: COMMANDS[state] ?? [],
  });
  const step = (id: string, label: string, status: Check['status'], detail: string) =>
    checks.push({ id, label, status, detail });
  const skipRest = (from: string[]) => {
    const labels: Record<string, string> = {
      credentials: 'API key accepted by SDP',
      wallet_selected: 'Sending wallet selected',
      wallet_visible: 'Wallet visible to the API key',
      wallet_executes: 'Wallet allowed to send',
      funds: 'Test USDC available',
    };
    for (const id of from) step(id, labels[id] ?? id, 'skipped', 'Waiting on an earlier step.');
  };

  if (!setup.hasApiKey || !client) {
    step(
      'api_key',
      'SDP_API_KEY set in .env',
      'fail',
      'No API key was found when the server started.',
    );
    step(
      'project_id',
      'SDP_PROJECT_ID set in .env',
      setup.hasProjectId ? 'ok' : 'unverified',
      'Only recipient registration and wallet creation need it.',
    );
    skipRest(['credentials', 'wallet_selected', 'wallet_visible', 'wallet_executes', 'funds']);
    return result('configuration_missing');
  }
  step(
    'api_key',
    'SDP_API_KEY set in .env',
    'ok',
    'An API key is configured. Its value is never shown.',
  );
  step(
    'project_id',
    'SDP_PROJECT_ID set in .env',
    setup.hasProjectId ? 'ok' : 'unverified',
    'Only recipient registration and wallet creation need it.',
  );

  let all: Wallet[];
  try {
    all = await listWallets(client);
  } catch (error) {
    const state = failureState(error);
    step('credentials', 'API key accepted by SDP', 'fail', SUMMARY[state]);
    skipRest(['wallet_selected', 'wallet_visible', 'wallet_executes', 'funds']);
    return result(state);
  }
  step('credentials', 'API key accepted by SDP', 'ok', 'SDP returned this key’s wallet list.');
  visibleWallets = all.map((w) => ({ custodyId: w.custodyId, address: w.address }));

  if (!setup.walletId) {
    step(
      'wallet_selected',
      'SDP_WALLET_ID set in .env',
      'fail',
      'Choose a custodyId from the list below.',
    );
    skipRest(['wallet_visible', 'wallet_executes', 'funds']);
    return result('wallet_not_selected');
  }
  step('wallet_selected', 'SDP_WALLET_ID set in .env', 'ok', 'A sending wallet is configured.');

  const selected = all.find((w) => w.custodyId === setup.walletId);
  if (!selected) {
    step(
      'wallet_visible',
      'Wallet visible to the API key',
      'fail',
      'SDP_WALLET_ID matches no visible wallet. Use the custodyId, not the providerId, and select the wallet under the key’s Access.',
    );
    skipRest(['wallet_executes', 'funds']);
    return result('wallet_inaccessible');
  }
  step(
    'wallet_visible',
    'Wallet visible to the API key',
    'ok',
    'The selected wallet is in this key’s scope.',
  );

  if (!selected.canExecute) {
    step(
      'wallet_executes',
      'Wallet allowed to send',
      'fail',
      'SDP reports runtime execution as disabled for this wallet.',
    );
    skipRest(['funds']);
    return result('wallet_execution_unavailable');
  }
  step(
    'wallet_executes',
    'Wallet allowed to send',
    'ok',
    'SDP reports runtime execution as allowed.',
  );

  let usdc: bigint;
  try {
    usdc = await balance(client, selected);
  } catch (error) {
    const state = failureState(error);
    step('funds', 'Test USDC available', 'fail', 'The balance could not be read.');
    return result(state === 'insufficient_permissions' ? 'wallet_inaccessible' : state);
  }
  wallet = { address: selected.address, usdc: formatUnits(usdc) };
  if (usdc === 0n) {
    step(
      'funds',
      'Test USDC available',
      'fail',
      'The balance is 0. Request test USDC from the Circle faucet.',
    );
    return result('insufficient_funds');
  }
  step('funds', 'Test USDC available', 'ok', `The wallet holds ${formatUnits(usdc)} test USDC.`);
  return result('ready');
}
