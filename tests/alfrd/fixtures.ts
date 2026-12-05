// CONTRACT §5 golden seed. Wallets are placeholders (the hash leaves them out).
import { minutesWorked } from '../../app/core/time.ts';
import type { Store, TimeEntry } from '../../app/core/types.ts';

export const WALLET_A = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
export const WALLET_B = 'So11111111111111111111111111111111111111112';
export const RESERVE = '11111111111111111111111111111111';

const rows: [string, string, string, string, string, TimeEntry['status']][] = [
  ['e_a_1', 'w_a', '2026-11-30', '07:30', '16:00', 'approved'],
  ['e_a_2', 'w_a', '2026-12-01', '07:30', '16:30', 'approved'],
  ['e_a_3', 'w_a', '2026-12-02', '07:30', '16:00', 'approved'],
  ['e_a_4', 'w_a', '2026-12-03', '08:00', '16:00', 'approved'],
  ['e_a_5', 'w_a', '2026-12-04', '07:30', '15:30', 'approved'],
  ['e_b_1', 'w_b', '2026-11-30', '08:00', '16:00', 'approved'],
  ['e_b_2', 'w_b', '2026-12-01', '08:00', '16:00', 'approved'],
  ['e_b_3', 'w_b', '2026-12-02', '08:00', '16:00', 'approved'],
  ['e_b_4', 'w_b', '2026-12-03', '08:00', '16:00', 'rejected'],
  ['e_b_5', 'w_b', '2026-12-04', '08:00', '16:00', 'approved'],
];

export function goldenStore(): Store {
  return {
    workers: [
      {
        id: 'w_a',
        name: 'Worker A',
        wallet: WALLET_A,
        rate_type: 'hourly',
        rate_pence: 2200,
        cis_status: 'registered',
      },
      {
        id: 'w_b',
        name: 'Worker B',
        wallet: WALLET_B,
        rate_type: 'day',
        rate_pence: 18000,
        cis_status: 'gross',
      },
    ],
    sites: [{ id: 'site_leeds_01', name: 'Leeds site 01' }],
    entries: rows.map(([id, worker_id, date, time_in, time_out, status]) => ({
      id,
      worker_id,
      date,
      site_id: 'site_leeds_01',
      task: 'Blockwork',
      time_in,
      time_out,
      break_minutes: 30,
      minutes: minutesWorked(time_in, time_out, 30),
      status,
      decided_by: 'Site Manager',
      decided_at: '2026-12-05T10:00:00.000Z',
      ...(status === 'rejected' ? { reject_reason: 'not on site' } : {}),
    })),
    payruns: [],
    paid_keys: {},
  };
}

export const GOLDEN_CANONICAL = `ALFRD-PAYRUN-v1
period=2026-W49
entry|e_a_1|w_a|2026-11-30|site_leeds_01|480|hourly|2200|20
entry|e_a_2|w_a|2026-12-01|site_leeds_01|510|hourly|2200|20
entry|e_a_3|w_a|2026-12-02|site_leeds_01|480|hourly|2200|20
entry|e_a_4|w_a|2026-12-03|site_leeds_01|450|hourly|2200|20
entry|e_a_5|w_a|2026-12-04|site_leeds_01|450|hourly|2200|20
entry|e_b_1|w_b|2026-11-30|site_leeds_01|0|day|18000|0
entry|e_b_2|w_b|2026-12-01|site_leeds_01|0|day|18000|0
entry|e_b_3|w_b|2026-12-02|site_leeds_01|0|day|18000|0
entry|e_b_5|w_b|2026-12-04|site_leeds_01|0|day|18000|0
pay|w_a|86900|17380|69520
pay|w_b|72000|0|72000
reserve|17380
`;
export const GOLDEN_HASH = '1ae16ddf8df1d02a54d948544711b894c5fc3866deb4b8046582e56f35ace543';
