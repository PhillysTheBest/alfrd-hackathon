import { type ApiError } from '../../src/payments/client.ts';
import { type Wallet } from '../../src/payments/wallets.ts';

const ADVICE: Record<string, string> = {
  CUSTODY_POLICY_REFUSED:
    'The wallet provider refused to sign. Review the wallet policy at your custody provider.',
  TRANSACTION_FAILED:
    'Check the test USDC balance and this record in the dashboard. Use a new reference only once the record shows failed.',
  IDEMPOTENCY_KEY_IN_FLIGHT:
    'The first attempt is still running. Wait, then retry with the same reference.',
  IDEMPOTENCY_KEY_REUSED:
    'This reference was already used with different details or another API key. Check the original record before choosing another reference.',
  IDEMPOTENCY_KEY_OUTCOME_UNKNOWN:
    'SDP cannot say whether the first attempt ran. Read the record in the dashboard before using a new reference.',
  RECURRING_PAYMENT_CHANGED:
    'The terms changed. Run subscription status, review them and use the new updatedAt.',
  ESTIMATE_NOT_AVAILABLE: 'Fees could not be estimated. Nothing was sent; try again shortly.',
};

export function hint(error: ApiError): string | null {
  const { code, action, reason, batchId, retryAfter } = error.detail;
  if (error.status === 401)
    return 'Check SDP_API_KEY in .env: use the whole key, created on the devnet dashboard, not expired or deleted.';
  if (code === 'INSUFFICIENT_PERMISSIONS') {
    const [area, verb] = action?.split('.') ?? [];
    return area && verb
      ? `Edit the API key in the dashboard and tick "${verb}" for "${area.replaceAll('_', ' ')}".`
      : 'Edit the API key in the dashboard and compare its permissions with the list on the SDP page (/sdp/).';
  }
  if (reason === 'wallet_out_of_scope')
    return 'Edit the API key in the dashboard and select this wallet under Access.';
  if (code === 'TRANSFER_BATCH_RUN_EXISTS')
    return `This payout run already exists and will not pay again. Check it: npm run payouts:cli -- status ${batchId ?? 'BATCH_ID'}`;
  if (code && Object.hasOwn(ADVICE, code)) return ADVICE[code]!;
  if (error.status === 429) {
    const wait = retryAfter === undefined ? 'a minute' : `${retryAfter} seconds`;
    return `Rate limited. Wait ${wait}, then retry with the same reference.`;
  }
  return null;
}

export function nextStep(
  selected: string | undefined,
  wallets: (Wallet & { usdc: bigint })[],
): string {
  if (!wallets.length)
    return "This key sees no wallets. Create one in the dashboard and select it under the key's Access.";
  if (!selected)
    return 'Set SDP_WALLET_ID in .env to the custodyId (not providerId) of your sending wallet.';
  const wallet = wallets.find((w) => w.custodyId === selected);
  if (!wallet)
    return 'SDP_WALLET_ID matches no wallet above. Use a custodyId value, not providerId.';
  if (!wallet.canExecute)
    return 'The selected wallet cannot send. Check its provider setup in the dashboard.';
  if (wallet.usdc === 0n)
    return `Get devnet USDC at https://faucet.circle.com/ (Solana Devnet) for ${wallet.address}`;
  return 'Ready. Preview a payment: npm run quickstart -- demo-001 RECIPIENT_ADDRESS 0.10';
}
