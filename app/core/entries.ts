// Creating time entries (CONTRACT §9 POST /api/alfrd/entries).
import { CoreError, isoWeek, minutesWorked } from './time.ts';
import type { Store, TimeEntry } from './types.ts';

export interface NewEntry {
  worker_id: string;
  date: string;
  site_id: string;
  task: string;
  time_in: string;
  time_out: string;
  break_minutes: number;
}

/**
 * Adds a submitted entry to the store and returns it. Throws NOT_FOUND (worker or site),
 * BAD_DATE / BAD_TIME, or DUPLICATE_DAY when the worker already has a non-rejected entry that day.
 */
export function createEntry(store: Store, input: NewEntry): TimeEntry {
  if (!store.workers.some((w) => w.id === input.worker_id))
    throw new CoreError('NOT_FOUND', `No worker ${input.worker_id}`);
  if (!store.sites.some((s) => s.id === input.site_id))
    throw new CoreError('NOT_FOUND', `No site ${input.site_id}`);
  isoWeek(input.date); // validates the date
  const minutes = minutesWorked(input.time_in, input.time_out, input.break_minutes);
  if (
    store.entries.some(
      (e) => e.worker_id === input.worker_id && e.date === input.date && e.status !== 'rejected',
    )
  )
    throw new CoreError(
      'DUPLICATE_DAY',
      `${input.worker_id} already has an entry on ${input.date}`,
    );

  const stem = `e_${input.worker_id.replace(/^w_/, '')}_`;
  let n = store.entries.filter((e) => e.id.startsWith(stem)).length + 1;
  while (store.entries.some((e) => e.id === `${stem}${n}`)) n++;
  const entry: TimeEntry = {
    id: `${stem}${n}`,
    worker_id: input.worker_id,
    date: input.date,
    site_id: input.site_id,
    task: input.task,
    time_in: input.time_in,
    time_out: input.time_out,
    break_minutes: input.break_minutes,
    minutes,
    status: 'submitted',
  };
  store.entries.push(entry);
  return entry;
}
