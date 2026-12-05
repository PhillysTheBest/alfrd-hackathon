// Builds a fresh store from seed data (demo/seed-data.json, or the CONTRACT §5 week built in).
// Entries go through core's createEntry, so a seed file gets the same checks as POST /entries.
import { address } from '../src/payments/values.ts';
import { createEntry } from './core/entries.ts';
import { emptyStore } from './core/store.ts';
import { isoWeek } from './core/time.ts';
import { CIS_PCT, type Site, type Store, type Worker } from './core/types.ts';

export interface SeedData {
  workers: Worker[];
  sites: Site[];
  // `id` is optional; if given it must be the id core would assign (e_a_1, e_a_2, …).
  entries: {
    id?: string;
    worker_id: string;
    date: string;
    site_id: string;
    task: string;
    time_in: string;
    time_out: string;
    break_minutes: number;
  }[];
}

const SITE = { id: 'site_leeds_01', name: 'Leeds, plot 14' };
const TASK = 'Blockwork, plot 14';
const GOLDEN: [worker: string, date: string, timeIn: string, timeOut: string][] = [
  ['w_a', '2026-11-30', '07:30', '16:00'],
  ['w_a', '2026-12-01', '07:30', '16:30'],
  ['w_a', '2026-12-02', '07:30', '16:00'],
  ['w_a', '2026-12-03', '08:00', '16:00'],
  ['w_a', '2026-12-04', '07:30', '15:30'],
  ['w_b', '2026-11-30', '08:00', '16:00'],
  ['w_b', '2026-12-01', '08:00', '16:00'],
  ['w_b', '2026-12-02', '08:00', '16:00'],
  ['w_b', '2026-12-03', '08:00', '16:00'],
  ['w_b', '2026-12-04', '08:00', '16:00'],
];

/** The CONTRACT §5 workers, site and week 2026-W49. Wallets come from the command line. */
export function goldenSeed(walletA: string, walletB: string): SeedData {
  return {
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
    entries: GOLDEN.map(([worker_id, date, time_in, time_out]) => ({
      worker_id,
      date,
      site_id: SITE.id,
      task: TASK,
      time_in,
      time_out,
      break_minutes: 30,
    })),
  };
}

/** The paid golden week. Worker C never goes in it, so its total and hash stay as CONTRACT §5. */
export const GOLDEN_WEEK = '2026-W49';
const C_DEFAULT_MONDAY = '2026-12-07'; // Monday of 2026-W50
const DAY_MS = 86_400_000;

/**
 * Adds Worker C (unregistered, so 30% CIS; hourly at £17.50) with five submitted days, Monday to
 * Friday, to seed data. The days go in the data's week when every entry shares one week other than
 * 2026-W49 (e.g. demo/seed-data-w50.json), else in 2026-W50. seedStore checks the wallet.
 */
export function withWorkerC(data: unknown, wallet: string): SeedData {
  const root = obj(data, 'the file');
  const workers = list(root.workers, 'workers');
  const sites = list(root.sites, 'sites');
  const entries = list(root.entries, 'entries');
  if (workers.some((w, i) => obj(w, `workers[${i}]`).id === 'w_c'))
    fail('w_c is already in the data, so --with-c would add it twice');
  const siteId = str(obj(sites[0], 'sites[0]').id, 'sites[0].id');
  const dates = entries.map((e, i) => str(obj(e, `entries[${i}]`).date, `entries[${i}].date`));
  let weeks: Set<string>;
  try {
    weeks = new Set(dates.map((d) => isoWeek(d)));
  } catch (err) {
    fail(`entries: ${err instanceof Error ? err.message : 'bad date'}`);
  }
  let monday = C_DEFAULT_MONDAY;
  const [only] = weeks;
  if (weeks.size === 1 && only !== GOLDEN_WEEK) {
    const t = Date.parse(`${dates[0]}T12:00:00Z`);
    const weekday = (new Date(t).getUTCDay() + 6) % 7; // Mon = 0
    monday = new Date(t - weekday * DAY_MS).toISOString().slice(0, 10);
  }
  const start = Date.parse(`${monday}T12:00:00Z`);
  const worker: Worker = {
    id: 'w_c',
    name: 'Worker C',
    wallet,
    rate_type: 'hourly',
    rate_pence: 1750,
    cis_status: 'unregistered',
  };
  return {
    ...(root as unknown as SeedData),
    workers: [...(workers as Worker[]), worker],
    sites: sites as Site[],
    entries: [
      ...(entries as SeedData['entries']),
      ...[0, 1, 2, 3, 4].map((d) => ({
        worker_id: 'w_c',
        date: new Date(start + d * DAY_MS).toISOString().slice(0, 10),
        site_id: siteId,
        task: 'Plastering, plot 14',
        time_in: '08:00',
        time_out: '16:15',
        break_minutes: 30,
      })),
    ],
  };
}

function fail(message: string): never {
  throw new Error(`Seed data: ${message}`);
}
function str(v: unknown, what: string): string {
  if (typeof v !== 'string' || v.trim() === '') fail(`${what} must be a non-empty string`);
  return v;
}
function list(v: unknown, what: string): unknown[] {
  if (!Array.isArray(v)) fail(`${what} must be an array`);
  return v;
}
function obj(v: unknown, what: string): Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) fail(`${what} must be an object`);
  return v as Record<string, unknown>;
}

/**
 * Checks seed data and returns a store with every entry "submitted". `wallets`, when given,
 * replaces the first workers' wallets in order. Wallets must be public addresses.
 */
export function seedStore(data: unknown, wallets: string[] = []): Store {
  const root = obj(data, 'the file');
  const store = emptyStore();
  store.workers = list(root.workers, 'workers').map((raw, i): Worker => {
    const w = obj(raw, `workers[${i}]`);
    const id = str(w.id, `workers[${i}].id`);
    const rateType = w.rate_type;
    if (rateType !== 'hourly' && rateType !== 'day') fail(`${id}.rate_type must be hourly or day`);
    const rate = w.rate_pence;
    if (typeof rate !== 'number' || !Number.isSafeInteger(rate) || rate <= 0)
      fail(`${id}.rate_pence must be a whole number of pence above 0`);
    const cis = w.cis_status;
    if (typeof cis !== 'string' || !Object.hasOwn(CIS_PCT, cis))
      fail(`${id}.cis_status must be gross, registered or unregistered`);
    let wallet: string;
    try {
      wallet = address(wallets[i] ?? str(w.wallet, `${id}.wallet`));
    } catch {
      fail(`${id}.wallet must be a Solana public address`);
    }
    return {
      id,
      name: str(w.name, `${id}.name`),
      wallet,
      rate_type: rateType,
      rate_pence: rate,
      cis_status: cis as Worker['cis_status'],
    };
  });
  if (wallets.length > store.workers.length)
    fail(`${wallets.length} wallets given for ${store.workers.length} workers`);
  if (new Set(store.workers.map((w) => w.id)).size !== store.workers.length)
    fail('worker ids must be unique');
  store.sites = list(root.sites, 'sites').map((raw, i) => {
    const s = obj(raw, `sites[${i}]`);
    return { id: str(s.id, `sites[${i}].id`), name: str(s.name, `sites[${i}].name`) };
  });
  list(root.entries, 'entries').forEach((raw, i) => {
    const e = obj(raw, `entries[${i}]`);
    const breakMinutes = e.break_minutes;
    if (typeof breakMinutes !== 'number') fail(`entries[${i}].break_minutes must be a number`);
    const input = {
      worker_id: str(e.worker_id, `entries[${i}].worker_id`),
      date: str(e.date, `entries[${i}].date`),
      site_id: str(e.site_id, `entries[${i}].site_id`),
      task: str(e.task, `entries[${i}].task`),
      time_in: str(e.time_in, `entries[${i}].time_in`),
      time_out: str(e.time_out, `entries[${i}].time_out`),
      break_minutes: breakMinutes,
    };
    let entry;
    try {
      entry = createEntry(store, input);
    } catch (err) {
      fail(`entries[${i}]: ${err instanceof Error ? err.message : 'invalid'}`);
    }
    if (e.id !== undefined && e.id !== entry.id)
      fail(`entries[${i}].id is ${String(e.id)}, but core numbers it ${entry.id}`);
  });
  return store;
}
