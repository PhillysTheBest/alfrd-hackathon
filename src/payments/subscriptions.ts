import { type Client, operationKey } from './client.ts';
import { recipient, checkRecipient, type Recipient } from './recipients.ts';
import { decodeTransfer } from './transfers.ts';
import {
  date,
  demoAmount,
  formatUnits,
  id,
  nullableSignature,
  periodHours,
  record,
  state,
  units,
  USDC_MINT,
} from './values.ts';
import { type Wallet } from './wallets.ts';
const PATH = '/v1/payments/recurring-payments';
function decodeSchedule(v: unknown) {
  const response = record(v);
  const r = record(response.recurringPayment);
  if (r.token !== USDC_MINT) throw new Error('Unexpected subscription token');
  return {
    id: id(r.id),
    walletId: id(r.sourceCustodyWalletId),
    recipient: recipient({
      counterpartyId: r.counterpartyId,
      counterpartyAccountId: r.counterpartyAccountId,
      destination: r.destinationAddress,
    }),
    amount: formatUnits(units(r.amount)),
    periodHours: periodHours(r.periodHours),
    updatedAt: date(r.updatedAt),
    nextDueAt: r.nextCollectionDueAt === null ? null : date(r.nextCollectionDueAt),
    authorizationSignature: nullableSignature(r.authorizationSignature),
    planCreationSignature: nullableSignature(r.planCreationSignature),
    status: state(r.status, [
      'pending_activation',
      'activating',
      'active',
      'updating',
      'canceling',
      'resuming',
      'paused',
      'canceled',
      'expired',
    ]),
    pausedReason: r.pausedReason == null ? null : id(r.pausedReason),
    tokenApproval:
      response.tokenApproval === undefined
        ? null
        : state(record(response.tokenApproval).status, ['revoked', 'kept', 'revoking']),
  };
}
export function prepareSubscription(input: unknown) {
  const s = record(input);
  return {
    reference: id(s.reference),
    recipient: recipient(s.recipient),
    amount: demoAmount(s.amount),
    periodHours: periodHours(s.periodHours),
  };
}
export async function createSubscription(
  client: Client,
  wallet: Wallet,
  input: { reference: string; recipient: Recipient; amount: string; periodHours: number },
) {
  if (!wallet.canExecute) throw new Error('Wallet cannot execute');
  const terms = prepareSubscription(input);
  const { recipient: r, amount } = terms;
  if (r.destination === wallet.address) throw new Error('Choose a different recipient');
  await checkRecipient(client, r);
  const s = decodeSchedule(
    await client.post(
      PATH,
      {
        sourceCustodyWalletId: wallet.custodyId,
        counterpartyId: r.counterpartyId,
        counterpartyAccountId: r.counterpartyAccountId,
        token: USDC_MINT,
        amount,
        periodHours: terms.periodHours,
      },
      operationKey('subscription', wallet.custodyId, terms.reference),
    ),
  );
  if (
    s.walletId !== wallet.custodyId ||
    s.recipient.counterpartyId !== r.counterpartyId ||
    s.recipient.counterpartyAccountId !== r.counterpartyAccountId ||
    s.recipient.destination !== r.destination ||
    s.amount !== amount ||
    s.periodHours !== terms.periodHours
  )
    throw new Error('Subscription response differs; inspect existing schedule');
  return s;
}
export async function getSubscription(client: Client, subscriptionId: string) {
  const s = decodeSchedule(await client.get(`${PATH}/${id(subscriptionId)}`));
  if (s.id !== subscriptionId) throw new Error('Subscription identity mismatch');
  return s;
}
export async function activateSubscription(
  client: Client,
  subscriptionId: string,
  reviewedAt: string,
  operation: string,
) {
  const s = await getSubscription(client, subscriptionId);
  if (s.status !== 'pending_activation' || s.updatedAt !== date(reviewedAt))
    throw new Error('Review current pending terms before activation');
  demoAmount(s.amount);
  await checkRecipient(client, s.recipient);
  return decodeSchedule(
    await client.post(
      `${PATH}/${s.id}/activate`,
      { expectedUpdatedAt: s.updatedAt },
      operationKey('activate', s.id, operation),
    ),
  );
}
export async function collectSubscription(
  client: Client,
  subscriptionId: string,
  reviewedAt: string,
  operation: string,
) {
  const s = await getSubscription(client, subscriptionId);
  if (
    s.status !== 'active' ||
    s.updatedAt !== date(reviewedAt) ||
    !s.nextDueAt ||
    Date.parse(s.nextDueAt) > Date.now()
  )
    throw new Error('Review an active, due subscription');
  demoAmount(s.amount);
  await checkRecipient(client, s.recipient);
  // SDP decides which period is due; do not retry a collection under a new key.
  const result = record(
    await client.post(
      `${PATH}/${s.id}/collect`,
      undefined,
      operationKey('collect', s.id, operation),
    ),
  );
  return {
    schedule: decodeSchedule(result),
    transfer: decodeTransfer(result.transfer),
    attempt: id(record(result.collectionAttempt).id),
  };
}
export async function cancelSubscription(
  client: Client,
  subscriptionId: string,
  operation: string,
) {
  const s = await getSubscription(client, subscriptionId);
  if (s.status === 'canceled') return { schedule: s, approval: s.tokenApproval ?? 'unknown' };
  if (s.status !== 'pending_activation' && s.status !== 'active' && s.status !== 'paused')
    throw new Error(`Schedule is ${s.status}; check its status again before cancellation`);
  const schedule = decodeSchedule(
    await client.post(`${PATH}/${s.id}/cancel`, undefined, operationKey('cancel', s.id, operation)),
  );
  return { schedule, approval: schedule.tokenApproval ?? 'unknown' };
}
