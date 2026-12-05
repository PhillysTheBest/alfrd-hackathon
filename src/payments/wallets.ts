import { type Client, operationKey } from './client.ts';
import { address, id, list, record, rawUnits, USDC_MINT, text } from './values.ts';

export interface Wallet {
  custodyId: string;
  providerId: string;
  address: string;
  canExecute: boolean;
}
function decodeWallet(value: unknown): Wallet {
  const w = record(value);
  if (typeof w.isRuntimeExecutionAllowed !== 'boolean')
    throw new Error('Unknown wallet execution permission');
  return {
    custodyId: id(w.id),
    providerId: id(w.walletId),
    address: address(w.publicKey),
    canExecute: w.isRuntimeExecutionAllowed,
  };
}
export async function wallets(client: Client): Promise<Wallet[]> {
  return list(record(await client.get('/v1/wallets')).wallets).map(decodeWallet);
}
export async function getWallet(client: Client, custodyId: string): Promise<Wallet> {
  const match = (await wallets(client)).find((w) => w.custodyId === id(custodyId));
  if (!match) throw new Error('Wallet not found in project');
  return match;
}
const WALLET_PROVIDERS = [
  'fireblocks',
  'privy',
  'coinbase_cdp',
  'para',
  'turnkey',
  'dfns',
  'ibm_haven',
  'utila',
];
export function walletProvider(name: string): string {
  if (!WALLET_PROVIDERS.includes(name))
    throw new Error(`Choose configured wallet provider: ${WALLET_PROVIDERS.join(', ')}`);
  return name;
}
export async function createWallet(
  client: Client,
  project: string,
  provider: string,
  reference: string,
): Promise<Wallet> {
  walletProvider(provider);
  return decodeWallet(
    record(
      await client.post(
        '/v1/wallets',
        { provider, label: `Alfrd ${id(reference)}`.slice(0, 100), purpose: 'transfer' },
        operationKey('wallet', project, reference),
      ),
    ).wallet,
  );
}
export async function balance(client: Client, wallet: Wallet): Promise<bigint> {
  const data = record(
    record(await client.get(`/v1/payments/wallets/${id(wallet.providerId)}/balances`))
      .walletBalances,
  );
  if (data.walletId !== wallet.providerId || data.address !== wallet.address)
    throw new Error('Wallet balance identity mismatch');
  let total = 0n;
  for (const v of list(data.balances)) {
    const b = record(v);
    if (text(b.mint) === USDC_MINT) {
      if (b.decimals !== 6 || b.confidential === true) throw new Error('Unexpected USDC balance');
      total += rawUnits(b.amount);
    }
  }
  return total;
}
