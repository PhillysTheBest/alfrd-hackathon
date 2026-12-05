import { inspectTransaction } from '../../src/solana/transactions.ts';
import { arg, commandLine, print, run } from './common.ts';
const USAGE = 'Usage: inspect SIGNATURE [DESTINATION AMOUNT [REFERENCE]]';
await run(async () => {
  const [sig, destination, amount, reference] = commandLine(USAGE, 4).args;
  if (destination && !amount) throw new Error(USAGE);
  print(
    await inspectTransaction(
      arg(sig, USAGE),
      destination && amount
        ? { destination, amount, ...(reference ? { reference } : {}) }
        : undefined,
    ),
  );
});
