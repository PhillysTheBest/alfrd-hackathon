import { type Client, operationKey } from './client.ts';
import { address, id, record } from './values.ts';
export interface Recipient {
  counterpartyId: string;
  counterpartyAccountId: string;
  destination: string;
}
export function recipient(v: unknown): Recipient {
  const r = record(v);
  return {
    counterpartyId: id(r.counterpartyId),
    counterpartyAccountId: id(r.counterpartyAccountId),
    destination: address(r.destination),
  };
}
export async function registerRecipient(
  client: Client,
  project: string,
  reference: string,
  destination: string,
): Promise<Recipient> {
  const ref = id(reference);
  const owner = address(destination);
  const c = record(
    record(
      await client.post(
        '/v1/counterparties',
        { externalId: ref, entityType: 'individual', displayName: `Demo ${ref}` },
        operationKey('contact', project, ref),
      ),
    ).counterparty,
  );
  if (c.externalId !== ref || c.status !== 'active') throw new Error('Unexpected counterparty');
  const counterpartyId = id(c.id);
  const a = record(
    record(
      await client.post(
        `/v1/counterparties/${counterpartyId}/accounts`,
        { accountKind: 'crypto_wallet', details: { network: 'solana', address: owner } },
        operationKey('account', project, ref),
      ),
    ).account,
  );
  const details = record(a.details);
  if (
    a.counterpartyId !== counterpartyId ||
    a.accountKind !== 'crypto_wallet' ||
    details.network !== 'solana' ||
    details.address !== owner
  )
    throw new Error('Recipient mismatch');
  return { counterpartyId, counterpartyAccountId: id(a.id), destination: owner };
}
export async function checkRecipient(client: Client, input: Recipient): Promise<void> {
  const r = recipient(input);
  const a = record(
    record(
      await client.get(
        `/v1/counterparties/${r.counterpartyId}/accounts/${r.counterpartyAccountId}`,
      ),
    ).account,
  );
  const d = record(a.details);
  if (
    a.id !== r.counterpartyAccountId ||
    a.counterpartyId !== r.counterpartyId ||
    a.status !== 'active' ||
    a.accountKind !== 'crypto_wallet' ||
    d.network !== 'solana' ||
    d.address !== r.destination
  )
    throw new Error('Recipient changed or unavailable; review before sending');
}
