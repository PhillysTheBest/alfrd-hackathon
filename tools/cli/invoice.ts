import { createInvoice, invoiceStatus } from '../../src/payments/invoices.ts';
import { date, demoAmount, id } from '../../src/payments/values.ts';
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
const USAGE =
  'Usage: invoice create REFERENCE AMOUNT EXPIRY [--execute] (EXPIRY like 2027-01-31T18:00:00Z) ' +
  '| invoice status REQUEST_ID';
await run(async () => {
  const { args, execute } = commandLine(USAGE, 4);
  const [action, a, b, expiry] = args;
  if (action === 'status') {
    const requestId = id(arg(a, USAGE));
    const { invoice, transfer } = await invoiceStatus(client(), requestId);
    print({ invoice, transfer });
    if (transfer?.signature)
      print(
        await chainEvidence(transfer.signature, {
          destination: invoice.destination,
          amount: invoice.amount,
          reference: invoice.reference,
        }),
      );
    return;
  }
  if (action !== 'create') throw new Error(USAGE);
  const input = {
    reference: id(arg(a, USAGE)),
    amount: demoAmount(arg(b, USAGE)),
    expiresAt: date(arg(expiry, USAGE)),
  };
  const c = client();
  const wallet = await selectedWallet(c);
  print({ ...input, destination: wallet.address });
  if (!approved(execute)) return;
  const invoice = await createInvoice(c, wallet, input);
  print({ ...invoice, paymentUrl: '(shared separately with payer)' });
  console.log(`Private payer link: ${invoice.paymentUrl}`);
});
