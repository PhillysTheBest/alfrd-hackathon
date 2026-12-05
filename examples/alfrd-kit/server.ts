import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { createClient } from '../../src/payments/client.ts';
import { getWallet } from '../../src/payments/wallets.ts';
import { id } from '../../src/payments/values.ts';
import { run } from '../../tools/cli/common.ts';
import { createHandler, type WebDeps } from './handler.ts';
import { createEvidenceStore } from './evidence.ts';
import { createIntentStore } from './intents.ts';
import { launchPath, openBrowser } from './launch.ts';
import { createDevReloader } from './dev-reload.ts';

await run(async () => {
  const args = process.argv.slice(2);
  const dev = args.includes('--dev');
  const startPath = launchPath(args.filter((arg) => arg !== '--dev'));
  const port = Number(process.env.WEB_PORT ?? 8787);
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw new Error('Set WEB_PORT to a whole number from 1024 to 65535');
  const apiKey = process.env.SDP_API_KEY ?? '';
  const walletId = process.env.SDP_WALLET_ID ?? '';
  const setup = {
    hasApiKey: apiKey.trim() !== '',
    hasProjectId: (process.env.SDP_PROJECT_ID ?? '').trim() !== '',
    walletId: walletId.trim() === '' ? null : walletId.trim(),
  };
  const payments: Pick<WebDeps, 'client' | 'wallet'> = {};
  let setupNote = 'payments are disabled until SDP is configured';
  if (setup.hasApiKey) {
    try {
      const client = createClient(apiKey);
      const wallet = setup.walletId ? await getWallet(client, id(setup.walletId)) : undefined;
      Object.assign(payments, wallet ? { client, wallet } : { client });
      if (wallet) setupNote = '';
      else setupNote = 'select a wallet with SDP_WALLET_ID to enable payments';
    } catch {
      setupNote = 'SDP is configured but not ready; open the Approval workspace for diagnostics';
    }
  }
  const runs = fileURLToPath(new URL('../../runs/', import.meta.url));
  const handler = createHandler({
    ...payments,
    setup,
    projectId: (process.env.SDP_PROJECT_ID ?? '').trim() || undefined,
    intents: createIntentStore(runs),
    evidence: createEvidenceStore(runs),
    publicDir: new URL('./public/', import.meta.url),
    ...(dev
      ? {
          devReload: createDevReloader([
            new URL('./public/', import.meta.url),
            new URL('../../templates/', import.meta.url),
          ]),
        }
      : {}),
  });
  const server = createServer((req, res) => void handler(req, res));
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  for (const track of ['payouts', 'invoices', 'agentic'])
    console.log(`Starter: http://localhost:${port}/template/${track}/`);
  const startUrl = `http://localhost:${port}${startPath ?? ''}`;
  if (dev)
    console.log('Dev mode: pages reload when files change; the server restarts on code changes.');
  else if (startPath && process.env.ALFRD_NO_BROWSER !== '1') openBrowser(startUrl);
  console.log(
    payments.wallet
      ? `Open ${startUrl} (devnet, wallet ${payments.wallet.address}). Stop with Ctrl+C.`
      : `Open ${startUrl} (${setupNote}). Stop with Ctrl+C.`,
  );
});
