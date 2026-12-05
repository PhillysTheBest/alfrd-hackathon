// Writes ALFRD_DATA_DIR/store.json with the CONTRACT §5 workers, site and week 2026-W49, every
// entry still "submitted" so the manager decides them on screen.
// Usage: npm run alfrd:seed -- <worker A wallet> <worker B wallet> [--force]
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { address } from '../src/payments/values.ts';
import { run } from '../tools/cli/common.ts';
import { dataDir, emptyStore, save } from './core/store.ts';
import { minutesWorked } from './core/time.ts';
import type { Store, TimeEntry } from './core/types.ts';

const SITE = { id: 'site_leeds_01', name: 'Leeds, plot 14' };
const TASK = 'Blockwork, plot 14';
const ENTRIES: [id: string, worker: string, date: string, timeIn: string, timeOut: string][] = [
  ['e_a_1', 'w_a', '2026-11-30', '07:30', '16:00'],
  ['e_a_2', 'w_a', '2026-12-01', '07:30', '16:30'],
  ['e_a_3', 'w_a', '2026-12-02', '07:30', '16:00'],
  ['e_a_4', 'w_a', '2026-12-03', '08:00', '16:00'],
  ['e_a_5', 'w_a', '2026-12-04', '07:30', '15:30'],
  ['e_b_1', 'w_b', '2026-11-30', '08:00', '16:00'],
  ['e_b_2', 'w_b', '2026-12-01', '08:00', '16:00'],
  ['e_b_3', 'w_b', '2026-12-02', '08:00', '16:00'],
  ['e_b_4', 'w_b', '2026-12-03', '08:00', '16:00'],
  ['e_b_5', 'w_b', '2026-12-04', '08:00', '16:00'],
];

await run(async () => {
  const args = process.argv.slice(2);
  const force = args.includes('--force');
  const wallets = args.filter((a) => a !== '--force');
  if (wallets.length !== 2)
    throw new Error('Usage: npm run alfrd:seed -- <worker A wallet> <worker B wallet> [--force]');
  const [walletA, walletB] = wallets.map((w) => address(w)) as [string, string];
  const dir = dataDir();
  const file = join(dir, 'store.json');
  // The store holds pay runs and paid_keys; overwriting it would forget what was already paid.
  if (existsSync(file) && !force)
    throw new Error(`${file} already exists. Add --force to replace it, pay history included.`);

  const store: Store = {
    ...emptyStore(),
    workers: [
      {
        id: 'w_a',
        name: 'Worker A',
        wallet: walletA,
        rate_type: 'hourly',
        rate_pence: 2200,
        cis_status: 'registered',
      },
      {
        id: 'w_b',
        name: 'Worker B',
        wallet: walletB,
        rate_type: 'day',
        rate_pence: 18000,
        cis_status: 'gross',
      },
    ],
    sites: [SITE],
    entries: ENTRIES.map(([id, worker, date, timeIn, timeOut]): TimeEntry => ({
      id,
      worker_id: worker,
      date,
      site_id: SITE.id,
      task: TASK,
      time_in: timeIn,
      time_out: timeOut,
      break_minutes: 30,
      minutes: minutesWorked(timeIn, timeOut, 30),
      status: 'submitted',
    })),
  };
  save(store, dir);
  console.log(`Seeded ${file}: 2 workers, 1 site, ${store.entries.length} submitted entries.`);
});
