import { balance, createWallet, walletProvider, wallets } from '../../src/payments/wallets.ts';
import { nextStep } from './hints.ts';
import { registerRecipient } from '../../src/payments/recipients.ts';
import { address, formatUnits, id } from '../../src/payments/values.ts';
import { approved, arg, client, commandLine, env, print, run } from './common.ts';
const USAGE =
  'Usage: setup check | setup wallet PROVIDER REFERENCE | setup recipient REFERENCE ADDRESS ' +
  '(add --execute to change anything)';
await run(async () => {
  const { args, execute } = commandLine(USAGE, 3);
  const [action = 'check', a, b] = args;
  if (action === 'check') {
    const c = client();
    const funded = await Promise.all(
      (await wallets(c)).map(async (w) => ({ ...w, usdc: await balance(c, w) })),
    );
    for (const w of funded) print({ ...w, usdc: formatUnits(w.usdc) });
    console.log(`Next: ${nextStep(process.env.SDP_WALLET_ID, funded)}`);
  } else if (action === 'wallet') {
    const provider = walletProvider(arg(a, USAGE));
    const reference = id(arg(b, USAGE));
    print({ provider, reference });
    if (approved(execute))
      print(await createWallet(client(), env('SDP_PROJECT_ID'), provider, reference));
  } else if (action === 'recipient') {
    const reference = id(arg(a, USAGE));
    const destination = address(arg(b, USAGE));
    print({ reference, destination });
    if (approved(execute))
      print(await registerRecipient(client(), env('SDP_PROJECT_ID'), reference, destination));
  } else throw new Error(USAGE);
});
