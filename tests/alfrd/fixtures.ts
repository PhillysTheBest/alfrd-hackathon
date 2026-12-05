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

// Second scenario (CONTRACT §5b): week 2026-W51 adds Worker C on 30% CIS (unregistered).
// Separate from the golden run above, which must not change.
export const WALLET_C = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';

const rowsW51: [string, string, string, string, string, TimeEntry['status']][] = [
  ['e_a_1', 'w_a', '2026-12-14', '07:30', '16:00', 'approved'],
  ['e_a_2', 'w_a', '2026-12-15', '07:30', '16:30', 'approved'],
  ['e_a_3', 'w_a', '2026-12-16', '07:30', '16:00', 'approved'],
  ['e_a_4', 'w_a', '2026-12-17', '08:00', '16:00', 'approved'],
  ['e_a_5', 'w_a', '2026-12-18', '07:30', '15:30', 'approved'],
  ['e_b_1', 'w_b', '2026-12-14', '08:00', '16:00', 'approved'],
  ['e_b_2', 'w_b', '2026-12-15', '08:00', '16:00', 'approved'],
  ['e_b_3', 'w_b', '2026-12-16', '08:00', '16:00', 'approved'],
  ['e_b_4', 'w_b', '2026-12-17', '08:00', '16:00', 'approved'],
  ['e_c_1', 'w_c', '2026-12-14', '07:30', '16:00', 'approved'],
  ['e_c_2', 'w_c', '2026-12-15', '07:30', '16:00', 'approved'],
  ['e_c_3', 'w_c', '2026-12-16', '08:00', '16:00', 'approved'],
  ['e_c_4', 'w_c', '2026-12-17', '07:30', '16:00', 'approved'],
  ['e_c_5', 'w_c', '2026-12-18', '07:30', '16:00', 'rejected'],
];

export function w51Store(): Store {
  const golden = goldenStore();
  return {
    ...golden,
    workers: [
      ...golden.workers,
      {
        id: 'w_c',
        name: 'Worker C',
        wallet: WALLET_C,
        rate_type: 'hourly',
        rate_pence: 1975,
        cis_status: 'unregistered',
      },
    ],
    entries: rowsW51.map(([id, worker_id, date, time_in, time_out, status]) => ({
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
      decided_at: '2026-12-19T10:00:00.000Z',
      ...(status === 'rejected' ? { reject_reason: 'not on site' } : {}),
    })),
  };
}

export const W51_CANONICAL = `ALFRD-PAYRUN-v1
period=2026-W51
entry|e_a_1|w_a|2026-12-14|site_leeds_01|480|hourly|2200|20
entry|e_a_2|w_a|2026-12-15|site_leeds_01|510|hourly|2200|20
entry|e_a_3|w_a|2026-12-16|site_leeds_01|480|hourly|2200|20
entry|e_a_4|w_a|2026-12-17|site_leeds_01|450|hourly|2200|20
entry|e_a_5|w_a|2026-12-18|site_leeds_01|450|hourly|2200|20
entry|e_b_1|w_b|2026-12-14|site_leeds_01|0|day|18000|0
entry|e_b_2|w_b|2026-12-15|site_leeds_01|0|day|18000|0
entry|e_b_3|w_b|2026-12-16|site_leeds_01|0|day|18000|0
entry|e_b_4|w_b|2026-12-17|site_leeds_01|0|day|18000|0
entry|e_c_1|w_c|2026-12-14|site_leeds_01|480|hourly|1975|30
entry|e_c_2|w_c|2026-12-15|site_leeds_01|480|hourly|1975|30
entry|e_c_3|w_c|2026-12-16|site_leeds_01|450|hourly|1975|30
entry|e_c_4|w_c|2026-12-17|site_leeds_01|480|hourly|1975|30
pay|w_a|86900|17380|69520
pay|w_b|72000|0|72000
pay|w_c|62212|18663|43549
reserve|36043
`;
export const W51_HASH = '0176dda354e7e4bf1bd25789827b3903505e3a0a8ea7dbf30c225d7a21411d80';
