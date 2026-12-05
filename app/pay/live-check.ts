// Read-only live check (app/pay/README.md steps 1 and 2). Prints each SDP wallet with its test
// USDC, the kit's next setup step, and a preview of the 0.01 test USDC memo transfer to the tax
// reserve. Money moves only with --execute, and only after the lead's go-ahead.
//
//   npm run alfrd:live-check                     preview only, sends nothing
//   npm run alfrd:live-check -- --execute        sends 0.01 test USDC with memo cis-test-001
//   npm run alfrd:live-check -- --reference cis-test-002 [--execute]
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { type Client } from '../../src/payments/client.ts';
import { sendPayment } from '../../src/payments/transfers.ts';
import { address, formatUnits, id, units } from '../../src/payments/values.ts';
import { balance, wallets } from '../../src/payments/wallets.ts';
import { explorer, inspectTransaction } from '../../src/solana/transactions.ts';
import { chainEvidence, client, run } from '../../tools/cli/common.ts';
import { nextStep } from '../../tools/cli/hints.ts';

export const MEMO_AMOUNT = '0.010000';
export const MEMO_REFERENCE = 'cis-test-001';

export interface LiveCheckInput {
  client: Client;
  /** SDP_WALLET_ID: the employer's custody id (cwlt_…). */
  walletId: string | undefined;
  /** ALFRD_TAX_RESERVE_ADDRESS: public address only. */
  reserve: string | undefined;
  reference?: string;
  execute: boolean;
  log?: (line: string) => void;
  /** Chain check after sending; tests pass a fake. */
  inspect?: typeof inspectTransaction;
}

export interface LiveCheckResult {
  ready: boolean;
  next: string;
  sent: boolean;
  signature: string | null;
  explorer: string | null;
}

export async function liveCheck(input: LiveCheckInput): Promise<LiveCheckResult> {
  const log = input.log ?? console.log;
  const show = (v: unknown) => log(JSON.stringify(v, null, 2));
  const c = input.client;

  const funded = await Promise.all(
    (await wallets(c)).map(async (w) => ({ ...w, usdc: await balance(c, w) })),
  );
  for (const w of funded) show({ ...w, usdc: formatUnits(w.usdc) });
  const next = nextStep(input.walletId, funded);
  log(`Next: ${next}`);
  const ready = next.startsWith('Ready');
  const result = { ready, next, sent: false, signature: null, explorer: null };

  if (!input.reserve) {
    log('ALFRD_TAX_RESERVE_ADDRESS is not set, so there is no memo transfer to preview.');
    return result;
  }
  const wallet = funded.find((w) => w.custodyId === input.walletId);
  if (!ready || !wallet) {
    log('Setup is not ready, so the memo transfer is not previewed.');
    return result;
  }
  const transfer = {
    reference: id(input.reference ?? MEMO_REFERENCE),
    destination: address(input.reserve),
    amount: MEMO_AMOUNT,
  };
  const available = wallet.usdc;
  show({ memoTransfer: { from: wallet.address, ...transfer, available: formatUnits(available) } });
  if (!input.execute) {
    log('Preview only: nothing was sent. With the lead’s go-ahead, add --execute.');
    return result;
  }
  if (available < units(transfer.amount)) throw new Error('Insufficient test USDC');

  // The SDP idempotency key comes from the reference, so rerunning with the same reference
  // returns the original transfer instead of sending a second one.
  const sent = await sendPayment(c, wallet, transfer);
  show(sent);
  if (!sent.signature) {
    log(
      `Transfer ${sent.id} is ${sent.status} with no signature yet. Rerun with the same reference.`,
    );
    return { ...result, sent: true };
  }
  const link = explorer(sent.signature);
  const inspect = input.inspect ?? chainEvidence;
  show(
    await inspect(sent.signature, { destination: transfer.destination, amount: transfer.amount }),
  );
  log(`Explorer: ${link}`);
  log(`Look for a Memo instruction containing "${transfer.reference}".`);
  return { ...result, sent: true, signature: sent.signature, explorer: link };
}

const isMain = (() => {
  try {
    return realpathSync(process.argv[1] ?? '') === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isMain)
  await run(async () => {
    const { values } = parseArgs({
      options: {
        execute: { type: 'boolean', default: false },
        reference: { type: 'string' },
      },
    });
    await liveCheck({
      client: client(),
      walletId: process.env.SDP_WALLET_ID,
      reserve: process.env.ALFRD_TAX_RESERVE_ADDRESS,
      ...(values.reference ? { reference: values.reference } : {}),
      execute: values.execute,
    });
  });
