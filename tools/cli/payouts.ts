import {
  estimatePayout,
  executePayout,
  getPayout,
  preparePayout,
} from '../../src/payments/payouts.ts';
import { balance } from '../../src/payments/wallets.ts';
import { explorer } from '../../src/solana/transactions.ts';
import { formatUnits, id, units } from '../../src/payments/values.ts';
import { approved, arg, client, commandLine, file, print, run, selectedWallet } from './common.ts';
const USAGE = 'Usage: payouts run INPUT.json [--execute] | payouts status BATCH_ID';
function show(batch: Awaited<ReturnType<typeof getPayout>>): void {
  const explorerLinks = batch.transfers.flatMap((t) =>
    t.signature ? [explorer(t.signature)] : [],
  );
  print({ ...batch, explorerLinks });
}
await run(async () => {
  const { args, execute } = commandLine(USAGE, 2);
  const [action, input] = args;
  if (action === 'status') {
    const batchId = id(arg(input, USAGE));
    show(await getPayout(client(), batchId));
    return;
  }
  if (action !== 'run') throw new Error(USAGE);
  const source = await file(arg(input, USAGE));
  const c = client();
  const wallet = await selectedWallet(c);
  const plan = preparePayout(wallet, source);
  const available = await balance(c, wallet);
  print({
    total: plan.total,
    available: formatUnits(available),
    recipients: plan.recipients,
    estimate: await estimatePayout(c, plan),
  });
  if (!approved(execute)) return;
  if (available < units(plan.total)) throw new Error('Insufficient test USDC');
  show(await executePayout(c, plan));
});
