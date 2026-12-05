import { type Client, operationKey } from './client.ts';
import { recipient, checkRecipient } from './recipients.ts';
import { decodeTransfer } from './transfers.ts';
import {
  address,
  DEMO_MAX,
  demoAmount,
  formatUnits,
  id,
  list,
  note,
  nullableId,
  record,
  state,
  units,
  USDC_MINT,
} from './values.ts';
import { type Wallet } from './wallets.ts';
const PATH = '/v1/payments/transfer-batches';
export function preparePayout(wallet: Wallet, input: unknown) {
  if (!wallet.canExecute) throw new Error('Wallet cannot execute');
  const p = record(input);
  const run = id(p.reference);
  const rows = list(p.recipients);
  if (rows.length < 1 || rows.length > 10) throw new Error('Demo supports 1–10 recipients');
  const seen = new Set<string>();
  const accounts = new Set<string>();
  const references = new Set<string>();
  let total = 0n;
  const recipients = rows.map((v) => {
    const r = recipient(v);
    const row = record(v);
    const externalId = id(row.reference);
    const amount = demoAmount(row.amount);
    if (
      r.destination === wallet.address ||
      seen.has(r.destination) ||
      accounts.has(r.counterpartyAccountId) ||
      references.has(externalId)
    )
      throw new Error('Duplicate or self recipient');
    seen.add(r.destination);
    accounts.add(r.counterpartyAccountId);
    references.add(externalId);
    total += units(amount);
    return { ...r, externalId, amount };
  });
  if (total > DEMO_MAX) throw new Error('Batch exceeds 100 test USDC');
  return {
    wallet,
    run,
    recipients,
    total: formatUnits(total),
    body: {
      sourceCustodyWalletId: id(wallet.custodyId),
      token: USDC_MINT,
      externalId: run,
      recipients: recipients.map(
        ({ counterpartyId, counterpartyAccountId, externalId, amount }) => ({
          counterpartyId,
          counterpartyAccountId,
          externalId,
          amount,
        }),
      ),
    },
  };
}
type PayoutPlan = ReturnType<typeof preparePayout>;
export async function estimatePayout(client: Client, plan: PayoutPlan) {
  const e = record(record(await client.post(`${PATH}/estimate`, plan.body)).estimate);
  const fees = record(e.estimatedFees);
  if (
    e.recipientCount !== plan.recipients.length ||
    typeof e.transactionCount !== 'number' ||
    !Number.isSafeInteger(e.transactionCount) ||
    e.transactionCount < 1 ||
    typeof fees.sponsored !== 'boolean'
  )
    throw new Error('Unexpected estimate');
  const warnings = list(e.warnings);
  return {
    recipientCount: e.recipientCount,
    transactionCount: e.transactionCount,
    sponsored: fees.sponsored,
    fees,
    warningCount: warnings.length,
  };
}
function decodeBatch(value: unknown) {
  const data = record(value);
  const b = record(data.batch);
  const recipients = list(data.recipients).map((v) => {
    const r = record(v);
    return {
      id: id(r.id),
      reference: nullableId(r.externalId),
      accountId: id(r.counterpartyAccountId),
      destination: address(r.destination),
      amount: formatUnits(units(r.amount)),
      status: state(r.status, ['pending', 'processing', 'confirmed', 'failed', 'archived']),
      transferId: nullableId(r.transferId),
      error: note(r.error),
    };
  });
  return {
    id: id(b.id),
    run: nullableId(b.externalId),
    walletId: nullableId(b.sourceCustodyWalletId),
    status: state(b.status, [
      'pending',
      'processing',
      'confirmed',
      'failed',
      'partially_failed',
      'archived',
    ]),
    recipients,
    transfers: list(data.transfers).map(decodeTransfer),
  };
}
export async function executePayout(client: Client, plan: PayoutPlan) {
  await Promise.all(plan.recipients.map((r) => checkRecipient(client, r)));
  const estimate = await estimatePayout(client, plan);
  if (estimate.warningCount) throw new Error('Estimate contains warnings; do not execute');
  const batch = decodeBatch(
    await client.post(
      `${PATH}/execute`,
      plan.body,
      operationKey('payout', plan.wallet.custodyId, plan.run),
    ),
  );
  if (
    batch.run !== plan.run ||
    batch.walletId !== plan.wallet.custodyId ||
    batch.recipients.length !== plan.recipients.length ||
    !plan.recipients.every((expected) =>
      batch.recipients.some(
        (actual) =>
          actual.reference === expected.externalId &&
          actual.accountId === expected.counterpartyAccountId &&
          actual.destination === expected.destination &&
          actual.amount === expected.amount,
      ),
    )
  )
    throw new Error('Batch response differs; inspect existing run, do not resend');
  return batch;
}
export async function getPayout(client: Client, batchId: string) {
  const batch = decodeBatch(await client.get(`${PATH}/${id(batchId)}`));
  if (batch.id !== batchId) throw new Error('Batch identity mismatch');
  return batch;
}
