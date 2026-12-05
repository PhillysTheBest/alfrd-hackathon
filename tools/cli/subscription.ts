import {
  activateSubscription,
  cancelSubscription,
  collectSubscription,
  createSubscription,
  getSubscription,
  prepareSubscription,
} from '../../src/payments/subscriptions.ts';
import { id } from '../../src/payments/values.ts';
import { explorer } from '../../src/solana/transactions.ts';
import { approved, arg, client, commandLine, file, print, run, selectedWallet } from './common.ts';
const USAGE =
  'Usage: subscription create INPUT.json | status ID | activate ID UPDATED_AT OPERATION_ID | ' +
  'collect ID UPDATED_AT OPERATION_ID | cancel ID OPERATION_ID (add --execute to change anything)';
await run(async () => {
  const { args, execute } = commandLine(USAGE, 4);
  const [action, a, b, operation] = args;
  if (action === 'create') {
    const terms = prepareSubscription(await file(arg(a, USAGE)));
    const c = client();
    const wallet = await selectedWallet(c);
    print({ ...terms, source: wallet.address });
    if (approved(execute)) print(await createSubscription(c, wallet, terms));
    return;
  }
  if (action !== 'status' && action !== 'activate' && action !== 'collect' && action !== 'cancel')
    throw new Error(USAGE);
  const subscriptionId = id(arg(a, USAGE));
  const c = client();
  const schedule = await getSubscription(c, subscriptionId);
  print(schedule);
  if (schedule.authorizationSignature)
    print({ authorization: explorer(schedule.authorizationSignature) });
  if (action === 'status' || !approved(execute)) return;
  if (action === 'cancel') {
    print(await cancelSubscription(c, subscriptionId, arg(b, USAGE)));
  } else if (action === 'activate') {
    print(await activateSubscription(c, subscriptionId, arg(b, USAGE), arg(operation, USAGE)));
  } else {
    const result = await collectSubscription(
      c,
      subscriptionId,
      arg(b, USAGE),
      arg(operation, USAGE),
    );
    print(result);
    if (result.transfer.signature) print({ explorer: explorer(result.transfer.signature) });
  }
});
