import { readJson, type Fetch } from '../payments/client.ts';
import {
  address,
  list,
  record,
  signature,
  USDC_MINT,
  rawUnits,
  formatUnits,
  units,
} from '../payments/values.ts';
const RPC = 'https://api.devnet.solana.com';
export type RejectionCode =
  | 'tx_failed'
  | 'wrong_recipient'
  | 'wrong_mint'
  | 'wrong_amount'
  | 'wrong_reference'
  | 'not_token_transfer';
export type Rejection = { code: RejectionCode; reason: string };
export function explorer(sig: string): string {
  return `https://explorer.solana.com/tx/${signature(sig)}?cluster=devnet`;
}
export async function inspectTransaction(
  sig: string,
  expected?: { destination: string; amount: string; reference?: string },
  fetcher: Fetch = fetch,
) {
  const txid = signature(sig);
  const want = expected && {
    owner: address(expected.destination),
    amount: units(expected.amount),
    reference: expected.reference === undefined ? null : address(expected.reference),
  };
  const response = await fetcher(RPC, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'getTransaction',
      params: [
        txid,
        { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 0 },
      ],
    }),
  });
  if (!response.ok) throw new Error(`RPC HTTP ${response.status}`);
  const data = record(await readJson(response));
  if (data.error !== undefined || data.id !== 1)
    throw new Error('RPC rejected transaction inspection');
  if (data.result === null)
    return { status: 'not-finalized-or-unavailable' as const, explorer: explorer(txid) };
  const tx = record(data.result);
  const meta = record(tx.meta);
  const transaction = record(tx.transaction);
  if (list(transaction.signatures)[0] !== txid || !Object.hasOwn(meta, 'err'))
    throw new Error('Unexpected RPC transaction');
  const status = meta.err === null ? ('finalized-success' as const) : ('finalized-failed' as const);
  if (status === 'finalized-failed') {
    const rejections: Rejection[] = [{ code: 'tx_failed', reason: 'Transaction failed on-chain' }];
    return {
      status,
      explorer: explorer(txid),
      ...(want && { matchesExpected: false, rejections }),
    };
  }
  if (!want) return { status, explorer: explorer(txid) };
  const message = record(transaction.message);
  const keys = list(message.accountKeys).map((k) => address(record(k).pubkey));
  const owned = (values: unknown, mint: (m: unknown) => boolean) =>
    list(values ?? []).flatMap((v) => {
      const b = record(v);
      if (!mint(b.mint)) return [];
      if (typeof b.owner !== 'string') throw new Error('Token owner evidence unavailable');
      return b.owner === want.owner ? [b] : [];
    });
  const isUsdc = (m: unknown) => m === USDC_MINT;
  const sum = (values: unknown) =>
    owned(values, isUsdc).reduce<bigint>((total, b) => {
      const amount = record(b.uiTokenAmount);
      if (amount.decimals !== 6) throw new Error('Unexpected USDC decimals');
      return total + rawUnits(amount.amount);
    }, 0n);
  const delta = sum(meta.postTokenBalances) - sum(meta.preTokenBalances);
  const referencePresent = want.reference === null ? null : keys.includes(want.reference);
  const recipientAccounts = new Set(
    [...owned(meta.postTokenBalances, isUsdc), ...owned(meta.preTokenBalances, isUsdc)]
      .map((b) => keys[b.accountIndex as number])
      .filter((k): k is string => k !== undefined),
  );
  const transferInstruction = hasTransferInstruction(message, meta, recipientAccounts, want.amount);
  const rejections: Rejection[] = [];
  if (delta !== want.amount) {
    if (owned(meta.postTokenBalances, () => true).length === 0)
      rejections.push({
        code: 'wrong_recipient',
        reason: 'No token balance for the expected recipient',
      });
    else if (owned(meta.postTokenBalances, isUsdc).length === 0)
      rejections.push({
        code: 'wrong_mint',
        reason: 'Recipient balance changed in a different token',
      });
    else
      rejections.push({
        code: 'wrong_amount',
        reason: `Recipient net credit is ${formatSigned(delta)}, expected ${formatUnits(want.amount)}`,
      });
  }
  if (referencePresent === false)
    rejections.push({ code: 'wrong_reference', reason: 'Reference key is not in the transaction' });
  if (transferInstruction === false)
    rejections.push({
      code: 'not_token_transfer',
      reason: 'No SPL Token transfer of the expected amount into the recipient token account',
    });
  return {
    status,
    explorer: explorer(txid),
    recipientNetCredit: formatSigned(delta),
    exactNetCredit: delta === want.amount,
    referencePresent,
    transferInstruction,
    matchesExpected: rejections.length === 0,
    rejections,
  };
}
const formatSigned = (n: bigint) => (n < 0n ? `-${formatUnits(-n)}` : formatUnits(n));
// A net credit alone can come from an unrelated instruction. The parsed instruction list is
// optional evidence: null means the RPC response carried none, not that the check passed.
function hasTransferInstruction(
  message: Record<string, unknown>,
  meta: Record<string, unknown>,
  recipientAccounts: Set<string>,
  amount: bigint,
): boolean | null {
  if (!Array.isArray(message.instructions)) return null;
  const inner = Array.isArray(meta.innerInstructions)
    ? meta.innerInstructions.flatMap((g) => {
        const instructions = record(g).instructions;
        return Array.isArray(instructions) ? instructions : [];
      })
    : [];
  return [...message.instructions, ...inner].some((raw) => {
    const ix = record(raw);
    if (ix.program !== 'spl-token' || typeof ix.parsed !== 'object' || ix.parsed === null)
      return false;
    const parsed = record(ix.parsed);
    if (parsed.type !== 'transfer' && parsed.type !== 'transferChecked') return false;
    const info = record(parsed.info);
    const checked = parsed.type === 'transferChecked';
    if (checked && info.mint !== USDC_MINT) return false;
    const raw64 = checked ? record(info.tokenAmount).amount : info.amount;
    return (
      typeof info.destination === 'string' &&
      recipientAccounts.has(info.destination) &&
      typeof raw64 === 'string' &&
      /^\d{1,20}$/.test(raw64) &&
      BigInt(raw64) === amount
    );
  });
}
