// Writes ALFRD_DATA_DIR/store.json with every entry still "submitted" so the manager decides them
// on screen. Data comes from --file, else demo/seed-data.json if it exists, else the built-in
// CONTRACT §5 week (2026-W49), which needs the two worker wallets on the command line.
// Usage: npm run alfrd:seed -- [--file <seed.json>] [<worker A wallet> <worker B wallet>] [--force]
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { run } from '../tools/cli/common.ts';
import { dataDir, save } from './core/store.ts';
import { goldenSeed, seedStore } from './seed-store.ts';

const USAGE =
  'Usage: npm run alfrd:seed -- [--file <seed.json>] [<worker A wallet> <worker B wallet>] [--force]';
const DEMO_FILE = new URL('../demo/seed-data.json', import.meta.url);

await run(async () => {
  const args = process.argv.slice(2);
  const force = args.includes('--force');
  const at = args.indexOf('--file');
  const fileArg = at === -1 ? undefined : args[at + 1];
  if (at !== -1 && (fileArg === undefined || fileArg.startsWith('--'))) throw new Error(USAGE);
  const wallets = args.filter(
    (a, i) => a !== '--force' && (at === -1 || (i !== at && i !== at + 1)),
  );
  if (wallets.some((a) => a.startsWith('--'))) throw new Error(USAGE);

  const source = fileArg ?? (existsSync(DEMO_FILE) ? DEMO_FILE : undefined);
  let data: unknown;
  if (source === undefined) {
    if (wallets.length !== 2) throw new Error(USAGE);
    data = goldenSeed(wallets[0]!, wallets[1]!);
  } else {
    try {
      data = JSON.parse(readFileSync(source, 'utf8'));
    } catch {
      throw new Error(`Could not read seed JSON from ${String(source)}`);
    }
  }
  const store = seedStore(data, wallets);

  const dir = dataDir();
  const file = join(dir, 'store.json');
  // The store holds pay runs and paid_keys; overwriting it would forget what was already paid.
  if (existsSync(file) && !force)
    throw new Error(`${file} already exists. Add --force to replace it, pay history included.`);
  save(store, dir);
  const from = source === undefined ? 'built-in CONTRACT §5 week' : String(source);
  console.log(
    `Seeded ${file} from ${from}: ${store.workers.length} workers, ${store.sites.length} site(s), ${store.entries.length} submitted entries.`,
  );
});
