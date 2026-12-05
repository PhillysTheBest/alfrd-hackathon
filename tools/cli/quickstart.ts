import { sendPayment } from '../../src/payments/transfers.ts';
import { balance } from '../../src/payments/wallets.ts';
import { address, demoAmount, formatUnits, id, units } from '../../src/payments/values.ts';
import {
  approved,
  arg,
  chainEvidence,
  client,
  commandLine,
  print,
  run,
  selectedWallet,
} from './common.ts';
const USAGE = 'Usage: quickstart REFERENCE ADDRESS AMOUNT [--execute]';
await run(async () => {
  const { args, execute } = commandLine(USAGE, 3);
  const [ref, recipient, value] = args;
  const reference = id(arg(ref, USAGE));
  const destination = address(arg(recipient, USAGE));
  const amount = demoAmount(arg(value, USAGE));
  const c = client();
  const wallet = await selectedWallet(c);
  const available = await balance(c, wallet);
  print({
    from: wallet.address,
    destination,
    amount,
    available: formatUnits(available),
    network: 'devnet',
  });
  if (!approved(execute)) return;
  if (available < units(amount)) throw new Error('Insufficient test USDC');
  const result = await sendPayment(c, wallet, { reference, destination, amount });
  print(result);
  if (result.signature) print(await chainEvidence(result.signature, { destination, amount }));
});
