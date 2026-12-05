import { type Client, operationKey } from './client.ts';
import {
  address,
  date,
  demoAmount,
  formatUnits,
  id,
  nullableId,
  record,
  state,
  text,
  units,
  USDC_MINT,
} from './values.ts';
import { type Wallet } from './wallets.ts';
import { getTransfer } from './transfers.ts';
const PATH = '/v1/payments/requests';
function decodeInvoice(v: unknown) {
  const r = record(v);
  if (r.token !== USDC_MINT || typeof r.paidLate !== 'boolean')
    throw new Error('Unexpected invoice');
  return {
    id: id(r.id),
    walletId: id(r.walletId),
    destination: address(r.destinationAddress),
    reference: address(r.reference),
    amount: formatUnits(units(r.amount)),
    status: state(r.status, ['awaiting_payment', 'paid', 'canceled', 'expired']),
    expiresAt: r.expiresAt === null ? null : date(r.expiresAt),
    transferId: nullableId(r.fulfilledByTransferId),
    paidLate: r.paidLate,
  };
}
function paymentLink(v: unknown): string {
  const token = text(v);
  if (!/^[A-Za-z0-9_-]{1,512}$/.test(token)) throw new Error('Unexpected payment link token');
  return `https://platform-devnet.solana.com/pay/${token}`;
}
export async function createInvoice(
  client: Client,
  wallet: Wallet,
  input: { reference: string; amount: string; expiresAt: string },
) {
  const amount = demoAmount(input.amount);
  const expiresAt = date(input.expiresAt);
  if (Date.parse(expiresAt) <= Date.now()) throw new Error('Expiry must be in the future');
  const r = record(
    await client.post(
      PATH,
      { walletId: wallet.providerId, token: USDC_MINT, amount, expiresAt },
      operationKey('invoice', wallet.custodyId, input.reference),
    ),
  );
  const invoice = decodeInvoice(r);
  if (
    invoice.walletId !== wallet.providerId ||
    invoice.destination !== wallet.address ||
    invoice.amount !== amount ||
    invoice.expiresAt === null ||
    Date.parse(invoice.expiresAt) !== Date.parse(expiresAt)
  )
    throw new Error('Invoice response differs; inspect dashboard');
  return { ...invoice, paymentUrl: paymentLink(r.publicToken) };
}
export async function getInvoice(client: Client, invoiceId: string) {
  const r = decodeInvoice(await client.get(`${PATH}/${id(invoiceId)}`));
  if (r.id !== invoiceId) throw new Error('Invoice identity mismatch');
  return r;
}
export async function invoiceStatus(client: Client, invoiceId: string) {
  const invoice = await getInvoice(client, invoiceId);
  const transfer = invoice.transferId ? await getTransfer(client, invoice.transferId) : null;
  return { invoice, transfer };
}
