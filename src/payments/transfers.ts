import { type Client, operationKey } from './client.ts';
import {
  address,
  demoAmount,
  id,
  note,
  nullableSignature,
  record,
  state,
  USDC_MINT,
  units,
} from './values.ts';
import { type Wallet } from './wallets.ts';
export function decodeTransfer(v: unknown) {
  const t = record(v);
  return {
    id: id(t.id),
    status: state(t.status, ['processing', 'confirmed', 'finalized', 'failed']),
    signature: nullableSignature(t.signature),
    error: note(t.error),
  };
}
export async function getTransfer(client: Client, transferId: string) {
  const t = decodeTransfer(
    record(await client.get(`/v1/payments/transfers/${id(transferId)}`)).transfer,
  );
  if (t.id !== transferId) throw new Error('Transfer identity mismatch');
  return t;
}
export async function sendPayment(
  client: Client,
  wallet: Wallet,
  input: { reference: string; destination: string; amount: string },
) {
  if (!wallet.canExecute) throw new Error('Wallet cannot execute');
  const destination = address(input.destination);
  const amount = demoAmount(input.amount);
  if (destination === wallet.address) throw new Error('Choose a different recipient');
  const body = {
    sourceCustodyWalletId: id(wallet.custodyId),
    destination,
    token: USDC_MINT,
    amount,
    memo: id(input.reference),
  };
  const t = record(
    record(
      await client.post(
        '/v1/payments/transfers/execute',
        body,
        operationKey('transfer', wallet.custodyId, input.reference),
      ),
    ).transfer,
  );
  if (
    t.source !== wallet.address ||
    t.destination !== destination ||
    (t.token !== USDC_MINT && t.token !== 'USDC') ||
    units(t.amount) !== units(amount)
  )
    throw new Error('Transfer response differs from request; inspect dashboard before retry');
  return decodeTransfer(t);
}
