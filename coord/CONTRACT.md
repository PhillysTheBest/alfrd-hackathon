# alfrd contract v1

This is the one agreement between the parts: `templates/alfrd/` (screens), `app/server.ts` + `app/routes.ts` (HTTP), `app/core/` (pay engine and store) and `app/pay/` (payments through the starter kit's SDP calls). If you need something different, **edit this file in a PR first, bump the version line, then post on the board** tagging whoever it affects. Don't change a shape silently in code.

Status: **draft v1.4** (v1.1 adds the §8/§9 route errors, v1.2 the CIS reserve retry, v1.3 the memo check result, v1.4 the 30% CIS scenario, see §10), written before any code. Units, keys and the hash format are fixed. Endpoint paths can still move until the first API PR merges.

---

## 1. Units and money

| Thing                | Unit                                                                                                                                                                                                                          | Type                             |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| Money in the app     | **pence** (GBP minor units)                                                                                                                                                                                                   | integer (`number`, always whole) |
| Money on chain       | devnet test USDC (Circle mint `4zMMC9…DncDU`, fixed in the kit), 6 decimals. Base units are `bigint`, and the SDP calls take a decimal string.                                                                                | `bigint` / `string`              |
| **Demo scale**       | `usdc_base = BigInt(pence) * 100n`, so **£1 = 0.01 test USDC**. The kit caps a batch at 100 test USDC, and the faucet gives small amounts. The UI shows the label "DEMO SCALE £1 = 0.01 USDC" wherever a USDC amount appears. |                                  |
| Conversion to string | `formatUnits(usdc_base)` from `src/payments/values.ts`, e.g. 69520 p → `"6.952000"`                                                                                                                                           |                                  |
| Time worked          | **minutes**                                                                                                                                                                                                                   | integer                          |
| Dates                | `YYYY-MM-DD`, Europe/London local date                                                                                                                                                                                        | string                           |
| Pay period           | ISO week, `YYYY-Www`, e.g. `2026-W49` (Mon 2026-11-30 to Sun 2026-12-06)                                                                                                                                                      | string                           |
| CIS rate             | whole percent: `0` (gross), `20` (registered) or `30` (unregistered), per worker from `cis_status` (§2, §5b)                                                                                                                  | integer                          |

No floats anywhere money is touched. Every rounding step is a floor on integers and is written out below.

## 2. Data model (`app/core/types.ts`)

```ts
export type CisStatus = 'gross' | 'registered' | 'unregistered'; // 0 / 20 / 30 %
export const CIS_PCT: Record<CisStatus, 0 | 20 | 30> = {
  gross: 0,
  registered: 20,
  unregistered: 30,
};

export interface Worker {
  id: string; // "w_a"
  name: string;
  wallet: string; // base58 public key
  rate_type: 'hourly' | 'day';
  rate_pence: number; // per hour if hourly, per day if day
  cis_status: CisStatus;
}

export interface Site {
  id: string;
  name: string;
} // "site_leeds_01"

export type EntryStatus = 'submitted' | 'approved' | 'rejected';
export interface TimeEntry {
  id: string; // "e_a_1"
  worker_id: string;
  date: string; // YYYY-MM-DD
  site_id: string;
  task: string; // free text, e.g. "Blockwork, plot 14"
  time_in: string; // "07:30"
  time_out: string; // "16:00"
  break_minutes: number;
  minutes: number; // = (time_out - time_in) - break_minutes, computed by core, > 0
  status: EntryStatus;
  decided_by?: string; // manager name, set on approve/reject
  decided_at?: string; // ISO timestamp
  reject_reason?: string;
}

// draft: preview only. pending: submitted to SDP, not all confirmed yet. paid: every worker
// transfer and the reserve transfer are confirmed or finalized. partially_failed / failed: see §8.
// unknown: we can't tell if SDP accepted it. NEVER resend with a new reference; check status.
export type PayRunStatus = 'draft' | 'pending' | 'paid' | 'partially_failed' | 'failed' | 'unknown';
export type LegStatus = 'pending' | 'processing' | 'confirmed' | 'finalized' | 'failed';
export interface PayLine {
  worker_id: string;
  wallet: string;
  entry_ids: string[]; // approved entries included
  minutes: number; // sum (hourly) or 0 (day)
  days: number; // count of approved entries
  gross_pence: number;
  cis_pct: 0 | 20 | 30;
  cis_pence: number;
  net_pence: number;
  usdc: string; // decimal string at demo scale, e.g. "6.952000"
  reference: string; // per-recipient SDP reference: `${worker_id}-${period}`, e.g. "w_a-2026-W49"
  status?: LegStatus; // from the SDP batch
  signature?: string; // the on-chain transaction that paid this worker
  error?: string;
}
export interface PayRun {
  id: string; // "run_2026-W49_1"
  period: string; // "2026-W49"
  status: PayRunStatus;
  lines: PayLine[];
  totals: { gross_pence: number; cis_pence: number; net_pence: number };
  reserve: {
    wallet: string;
    usdc: string;
    reference: string;
    status?: LegStatus;
    signature?: string;
  };
  hash: string; // 64 hex, see §4
  payout_reference: string; // SDP batch reference: `payrun-${period}`, e.g. "payrun-2026-W49"
  batch_id?: string; // SDP transfer-batch id once accepted
  error?: { code: PayErrorCode; message: string };
  created_at: string;
  paid_at?: string;
}

export interface Store {
  // data/store.json
  workers: Worker[];
  sites: Site[];
  entries: TimeEntry[];
  payruns: PayRun[];
  paid_keys: Record<string, { run_id: string; signature: string }>; // key = `${worker_id}:${period}`, written when that worker's leg is confirmed
}
```

## 3. Pay calculation (`app/core/calc.ts`)

```ts
export function calcPayRun(
  store: Store,
  period: string,
  reserveWallet: string,
): Omit<PayRun, 'id' | 'status' | 'attempts' | 'created_at'>;
```

For each worker with at least one **approved** entry whose date falls in `period`:

- **Hourly:** `gross = floor(sum(minutes) × rate_pence / 60)`. This is computed on the week's total minutes, not per day, so rounding happens once.
- **Day rate:** `gross = (number of approved entries) × rate_pence`. One approved entry is one day. Half days are out of scope.
- `cis = floor(gross × cis_pct / 100)`. CIS applies to labour only, and all our amounts are labour.
- `net = gross − cis`.

`submitted` and `rejected` entries are never paid. Workers are ordered by `worker_id`, and entries by `(worker_id, date, id)`. Overtime is out of scope for v1.

## 4. Timesheet hash and where it's stored (`app/core/hash.ts`)

The canonical text is UTF-8, with lines joined by `\n` and a trailing `\n`:

```
ALFRD-PAYRUN-v1
period=<period>
entry|<entry_id>|<worker_id>|<date>|<site_id>|<minutes or 0 for day rate>|<rate_type>|<rate_pence>|<cis_pct>     (one per included entry, sorted)
pay|<worker_id>|<gross>|<cis>|<net>                                                                             (one per line, sorted)
reserve|<total cis>
```

`hash = lowercase hex SHA-256(canonical text)`. Wallet addresses are left out on purpose, because the transaction itself shows who was paid and leaving them out keeps the golden test reproducible on any machine.

**Where the hash goes.** The kit's single transfer (`sendPayment` in `src/payments/transfers.ts`) sends its reference to SDP as `memo`. SDP payout batches don't carry one. So the **CIS reserve transfer's reference** carries the fingerprint:

`reserve.reference = "cis-" + period + "-" + hash` → e.g. `cis-2026-W49-1ae16ddf…e543` (77 characters, within the kit's `[A-Za-z0-9_-]`, 100-character limit).

The payslip shows `hash`, the canonical text and the reserve transaction's Explorer link, so a worker can recompute the hash with any SHA-256 tool.

**Memo check result (devnet, 2026-12-05): NOT on chain.** The `cis-test-001` transfer has only create-ATA and the SPL transfer, with no Memo instruction; SDP keeps the reference as `memo` on its own transfer record (`app/pay/README.md`). So the hash is **stored with the SDP transfer reference, not on chain**. The amounts and wallets are on chain, and `verifyLeg` checks them. No screen, doc or voiceover may say the hash is on chain or in an on-chain memo.

## 5. Golden pay run (the test everyone checks against)

Seed: `site_leeds_01`. Week `2026-W49`.

| Worker   | id    | Rate                       | CIS             |
| -------- | ----- | -------------------------- | --------------- |
| Worker A | `w_a` | hourly, 2200 p/h (£22.00)  | registered, 20% |
| Worker B | `w_b` | day, 18000 p/day (£180.00) | gross, 0%       |

| Entry | Worker | Date       | In    | Out   | Break | Minutes | Manager                    |
| ----- | ------ | ---------- | ----- | ----- | ----- | ------- | -------------------------- |
| e_a_1 | w_a    | 2026-11-30 | 07:30 | 16:00 | 30    | 480     | approve                    |
| e_a_2 | w_a    | 2026-12-01 | 07:30 | 16:30 | 30    | 510     | approve                    |
| e_a_3 | w_a    | 2026-12-02 | 07:30 | 16:00 | 30    | 480     | approve                    |
| e_a_4 | w_a    | 2026-12-03 | 08:00 | 16:00 | 30    | 450     | approve                    |
| e_a_5 | w_a    | 2026-12-04 | 07:30 | 15:30 | 30    | 450     | approve                    |
| e_b_1 | w_b    | 2026-11-30 | 08:00 | 16:00 | 30    | 450     | approve                    |
| e_b_2 | w_b    | 2026-12-01 | 08:00 | 16:00 | 30    | 450     | approve                    |
| e_b_3 | w_b    | 2026-12-02 | 08:00 | 16:00 | 30    | 450     | approve                    |
| e_b_4 | w_b    | 2026-12-03 | 08:00 | 16:00 | 30    | 450     | **reject** ("not on site") |
| e_b_5 | w_b    | 2026-12-04 | 08:00 | 16:00 | 30    | 450     | approve                    |

Expected:

|                                      | gross (p)                    | cis (p) | net (p) | test USDC at demo scale |
| ------------------------------------ | ---------------------------- | ------- | ------- | ----------------------- |
| w_a                                  | 86900 (2370 min × 2200 / 60) | 17380   | 69520   | `"6.952000"`            |
| w_b                                  | 72000 (4 days)               | 0       | 72000   | `"7.200000"`            |
| reserve                              |                              |         | 17380   | `"1.738000"`            |
| **total out of the employer wallet** |                              |         |         | **`"15.890000"`**       |

Expected canonical text and hash:

```
ALFRD-PAYRUN-v1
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

sha256 = 1ae16ddf8df1d02a54d948544711b894c5fc3866deb4b8046582e56f35ace543
```

`app/core` must reproduce this exactly in `tests/alfrd/golden.test.ts` (run by `npm test`). If you change §3 or §4, this hash changes, and you update it here in the same PR.

### 5b. Second scenario: a worker on 30% CIS (week `2026-W51`)

A separate check that a second worker with a deduction is taken at their own rate. It does not replace or change the golden run above. CIS rates follow HMRC: `gross` 0%, `registered` (verified) 20%, `unregistered` (unverified or not registered) 30%, set per worker by `cis_status` (§2). The rounding is §3's, unchanged: `cis = floor(gross × cis_pct / 100)`, so a part penny of CIS stays with the worker.

Same site and break (30 min). Worker A and Worker B as §5, two weeks later: Worker A works the same five days, Worker B works Mon to Thu (all approved). New worker:

| Worker   | id    | Rate                      | CIS               |
| -------- | ----- | ------------------------- | ----------------- |
| Worker C | `w_c` | hourly, 1975 p/h (£19.75) | unregistered, 30% |

`w_c` works 2026-12-14 to 2026-12-17 (480, 480, 450, 480 min, approved) and 2026-12-18 (`e_c_5`, rejected "not on site").

|                                      | gross (p)                            | cis (p)                              | net (p) | test USDC at demo scale |
| ------------------------------------ | ------------------------------------ | ------------------------------------ | ------- | ----------------------- |
| w_a (20%)                            | 86900                                | 17380                                | 69520   | `"6.952000"`            |
| w_b (0%)                             | 72000 (4 days)                       | 0                                    | 72000   | `"7.200000"`            |
| w_c (30%)                            | 62212 (1890 × 1975 / 60 = 62212.5 ↓) | 18663 (62212 × 30 / 100 = 18663.6 ↓) | 43549   | `"4.354900"`            |
| reserve (17380 + 18663)              |                                      |                                      | 36043   | `"3.604300"`            |
| **total out of the employer wallet** |                                      |                                      |         | **`"22.111200"`**       |

`sha256 = 0176dda354e7e4bf1bd25789827b3903505e3a0a8ea7dbf30c225d7a21411d80`. The canonical text and the checks are in `tests/alfrd/fixtures.ts` (`W51_CANONICAL`) and `tests/alfrd/cis30.test.ts`.

## 6. Environment (`.env.example`, names only)

The kit's own settings, explained in `.env.example` and on the kit's `/sdp/` page:

```
SDP_API_KEY=                 # sandbox key, starts sf_. Secret. Never in a file other than .env, a chat or a recording.
SDP_PROJECT_ID=alfrd         # local label only, keeps references apart
SDP_WALLET_ID=               # custody ID (cwlt_…) of the EMPLOYER wallet. Not the provider wallet ID.
```

Ours:

```
ALFRD_TAX_RESERVE_ADDRESS=   # public address of a second SDP wallet (or any devnet address)
ALFRD_DATA_DIR=./data        # gitignored
```

Worker wallets are **public addresses only**, stored in `data/store.json` by the seed. alfrd never holds a private key: the employer wallet is custodied by SDP, and workers only receive.

## 7. Payments interface (`app/pay/index.ts`, R2)

It wraps the kit and invents no new payment path. The kit's operations in `examples/alfrd-kit/operations.ts` already save an intent before every SDP call, lock per reference, refuse a reused reference with different terms (409), and return `repeated: true` for a reference that's already accepted. **We reuse that and don't reimplement it.**

```ts
import type { PayRun } from '../core/types.ts';

export type PayErrorCode =
  | 'ALREADY_PAID' // paid_keys hit, or the kit returned repeated: true
  | 'TERMS_CHANGED' // kit 409: same reference, different amounts → hours changed after paying
  | 'INSUFFICIENT_FUNDS' // employer balance < run total (checked by us before preview)
  | 'NOT_CONFIGURED' // kit 503: SDP not set up
  | 'OUTCOME_UNKNOWN' // kit intent status "unknown": do not resend; check status
  | 'PROVIDER_ERROR'; // SDP said no (intent status "error"); safe to retry with the SAME reference

export class PayError extends Error {
  constructor(
    public code: PayErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Kit preview for the legs not yet accepted. Returns the kit's approval tokens. Sends nothing.
 * A leg with nothing to send gets the token "": the reserve when cis_pence is 0, and the batch
 * when its intent is already accepted (a reserve retry, §8 step 0r).
 */
export function previewRun(
  run: PayRun,
): Promise<{ payoutToken: string; reserveToken: string; balance: string; fees: unknown }>;

/**
 * Execute the tokens: payout first, then the reserve transfer. Returns the run with batch_id and leg statuses.
 * Throws a PayError only if the batch was not accepted. Once the batch is accepted it never throws for the
 * reserve: it returns the run with reserve.status "failed", status "partially_failed" and `error`
 * (reserve intent "error"), or status "unknown" and `error` (reserve intent "unknown").
 */
export function executeRun(
  run: PayRun,
  tokens: { payoutToken: string; reserveToken: string },
): Promise<PayRun>;

/** Read the batch (getPayout) and the reserve transfer (getTransfer), and map them onto the run's legs. Never sends. */
export function refreshRun(run: PayRun): Promise<PayRun>;

/** Chain check for one leg via src/solana/transactions.ts inspectTransaction. */
export function verifyLeg(
  signature: string,
  destination: string,
  usdc: string,
): Promise<{
  matchesExpected: boolean;
  rejections: { code: string; reason: string }[];
  explorer: string;
}>;
```

`app/server.ts` builds it with `createKitPay({ client, wallet, projectId, intents })` from `app/pay/index.ts`, sharing one `createIntentStore(...)` with the kit handler. Errors are `PayError` with a `PayErrorCode` in `.code`. `previewRun` returns `fees: null`, because SDP estimates batch fees only at execute, once recipients are registered.

How kit requests map to ours:

| Our call | Kit call (in process, via `createOperations`)                                                                  | Reference                                        |
| -------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| batch    | `preview('payout', { reference, recipients: [{ reference, destination, amount }] })` then `execute({ token })` | `payrun-2026-W49`, and per worker `w_a-2026-W49` |
| reserve  | `preview('transfer', { reference, destination, amount })` then `execute({ token })`                            | `cis-2026-W49-<hash>`                            |
| status   | `status('payout', ref)` and `status('transfer', ref)`                                                          | same                                             |

The kit allows 1 to 10 recipients per batch and 100 test USDC per batch. **SDP may settle a batch in several transactions**, so each worker leg has its own status and signature. We never claim "one atomic transaction".

## 8. Send and retry protocol (`app/routes.ts` → `app/pay`)

This is the part we explain to judges. **References never change for a given week**, so a retry is always the same request, and the provider and the kit both dedupe it.

```
preview(period):
  0. If the week has a run that is "pending", "unknown" or "partially_failed" → 409 RUN_IN_PROGRESS, body includes `run`,
     except a reserve retry (0r).
  0r. Reserve retry: the week's run is "partially_failed", run.reserve.status is "failed", and every worker leg is
      "confirmed" or "finalized". (Failed worker legs go through the SDP dashboard first; processing ones are waited for.)
      Skip steps 1 and 2: do not recalculate. calcPayRun's hash must still equal run.hash, else 409 TERMS_CHANGED.
      Balance < reserve amount → 402 INSUFFICIENT_FUNDS. pay.previewRun(the stored run) → payoutToken "" (the batch
      is already accepted, nothing to resend) and a reserveToken for the SAME `cis-<period>-<hash>` reference.
      The run keeps its id, references and status "partially_failed". Show the preview: "Retry CIS reserve only".
  1. If every worker in the run has a paid_keys entry → 409 ALREADY_PAID, with `paid: [{ worker_id, run_id, signature, explorer }]`.
  2. calcPayRun → hash → amounts at demo scale.
  3. Employer balance (kit balance()) < total → 402 INSUFFICIENT_FUNDS, nothing previewed.
  4. pay.previewRun → kit tokens. Store run status "draft". Show the preview.

pay(run_id, tokens):          the operator clicked "Approve and pay" on the preview
  4a. Only a "draft" run can be paid, plus a "partially_failed" run that passes the 0r test (a reserve retry).
      A reserve retry sends payoutToken "" and a non-empty reserveToken; payoutToken "" is accepted only then.
      A "failed" run → 409 NOT_PREVIEWED: retry is preview again (same run id and references), then pay.
      A "pending", "unknown" or other "partially_failed" run → 409 RUN_IN_PROGRESS.
  4b. Save the run as status "unknown" BEFORE calling pay, so a crash mid-call never leaves a payable draft.
  5. pay.executeRun. The kit writes the intent BEFORE calling SDP, so a crash leaves a record.
       kit repeated: true        → ALREADY_PAID, show the original result (no second payment)
       kit 409 different terms   → TERMS_CHANGED, refuse (a paid week is closed)
       intent "error"            → status "failed", reason shown, Retry allowed (same references)
       intent "unknown"          → status "unknown". UI shows "We don't know yet" + Check status. NO retry button.
       accepted                  → status "pending"
       batch accepted, reserve not (executeRun returns it, does not throw)
                                 → keep executeRun's status and `error` as returned ("partially_failed" with
                                   reserve.status "failed", or "unknown"). Do not overwrite them with "pending".
                                   "partially_failed" here is retried by 0r once the worker legs settle.
  6. refresh(run_id), polled by the UI every 3 s:
       all legs confirmed|finalized → "paid", write paid_keys for each worker
       some legs failed             → "partially_failed": show which leg and why.
                                       A failed worker leg: retry through the SDP dashboard (kit rule), then refresh.
                                       A failed reserve leg: Retry CIS reserve (0r, then pay), never a new reference.
       still processing             → stays "pending", showing each signature as it appears
```

Only `finalized` is irreversible. The payslip shows "Confirmed" or "Finalized" exactly as the provider reports it, and never upgrades one to the other.

## 9. HTTP API (`app/routes.ts`, mounted in front of the kit handler on the same origin)

Our routes are all under `/api/alfrd/`, and everything else falls through to the kit handler. The UI is served by the kit at `/template/alfrd/` (same origin, which the CSP needs). JSON in and out. Errors are `{ error: { code, message } }`. Every route can return 400 `BAD_REQUEST` (malformed body or parameters) and 404 `NOT_FOUND` (unknown worker, site, entry or run). A 409 `ALREADY_PAID` body also carries `paid: [{ worker_id, run_id, signature, explorer }]`, one per paid worker. A 409 `RUN_IN_PROGRESS` body also carries `run: PayRun`. Money is in pence, plus `usdc` strings where shown.

| Method and path                                           | Body                                                                   | 200 response                                                                                                                                       | Errors                                                                                                                       |
| --------------------------------------------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/alfrd/workers`                                  |                                                                        | `Worker[]`                                                                                                                                         |                                                                                                                              |
| `GET /api/alfrd/sites`                                    |                                                                        | `Site[]`                                                                                                                                           |                                                                                                                              |
| `POST /api/alfrd/entries`                                 | `{ worker_id, date, site_id, task, time_in, time_out, break_minutes }` | `TimeEntry` (submitted)                                                                                                                            | 400 `BAD_TIME`; 409 `DUPLICATE_DAY`                                                                                          |
| `GET /api/alfrd/entries?period=2026-W49&status=submitted` |                                                                        | `TimeEntry[]`                                                                                                                                      |                                                                                                                              |
| `POST /api/alfrd/entries/:id/approve`                     | `{ manager }`                                                          | `TimeEntry`                                                                                                                                        | 409 `NOT_SUBMITTED`; 409 `ALREADY_PAID` (week closed); 409 `RUN_IN_PROGRESS`                                                 |
| `POST /api/alfrd/entries/:id/reject`                      | `{ manager, reason }`                                                  | `TimeEntry`                                                                                                                                        | same                                                                                                                         |
| `GET /api/alfrd/attention`                                |                                                                        | `{ submitted: TimeEntry[], pending: PayRun[], failed: PayRun[], unknown: PayRun[] }`                                                               |                                                                                                                              |
| `POST /api/alfrd/payruns/preview`                         | `{ period }`                                                           | `{ run: PayRun, tokens, balance }` (nothing sent). A reserve retry (§8 0r) returns the stored `partially_failed` run with `tokens.payoutToken: ""` | 409 `ALREADY_PAID` + `paid[]`; 409 `RUN_IN_PROGRESS`; 400 `NOTHING_APPROVED`; 402 `INSUFFICIENT_FUNDS`; 503 `NOT_CONFIGURED` |
| `POST /api/alfrd/payruns/:id/pay`                         | `{ tokens }`                                                           | `PayRun` (`pending`, `failed`, `unknown`, or `partially_failed` if the reserve failed after the batch was accepted)                                | 409 `ALREADY_PAID`; 409 `TERMS_CHANGED`; 409 `NOT_PREVIEWED`; 409 `RUN_IN_PROGRESS`                                          |
| `GET /api/alfrd/payruns/:id`                              |                                                                        | `PayRun`, refreshed from SDP                                                                                                                       | 404 `NOT_FOUND`                                                                                                              |
| `GET /api/alfrd/payslips/:worker_id/:period`              |                                                                        | `Payslip`                                                                                                                                          | 404 if not paid                                                                                                              |
| `GET /api/alfrd/payslips/:worker_id/:period/verify`       |                                                                        | `verifyLeg` result for the worker leg and the reserve leg                                                                                          |                                                                                                                              |

```ts
export interface Payslip {
  worker: Pick<Worker, 'id' | 'name' | 'wallet' | 'rate_type' | 'rate_pence' | 'cis_status'>;
  period: string;
  days: {
    date: string;
    site: string;
    task: string;
    time_in: string;
    time_out: string;
    minutes: number;
    status: EntryStatus;
    reject_reason?: string;
  }[];
  gross_pence: number;
  cis_pct: number;
  cis_pence: number;
  net_pence: number;
  usdc: string;
  status: LegStatus;
  signature: string;
  explorer: string;
  hash: string;
  canonical: string;
  reserve_signature: string;
  reserve_explorer: string;
}
```

The kit's own routes (`/api/readiness`, `/api/payouts/*`, `/api/transfers/*`, `/api/ops/execute`) keep working, and the kit's setup page stays at `/sdp/`.

## 10. Changelog

- v1 (2026-12-05): first draft from the product plan, rebuilt on the Alfrd Solana Kit (SDP payouts and transfers, demo scale £1 = 0.01 test USDC).
- v1.1 (2026-12-05): §8/§9 route errors, approved by Philbert: 409 `RUN_IN_PROGRESS` (preview, pay, approve or reject while the week's run is pending, unknown or partially_failed; body has `run`), 409 `NOT_PREVIEWED` (pay on a failed run; retry is preview then pay with the same references), 400 `BAD_REQUEST` and 404 `NOT_FOUND` on every route, `paid[]` in the `ALREADY_PAID` body, and the run is saved as `unknown` just before calling pay.
- v1.3 (2026-12-05): §4 records the memo check: the hash is stored with the SDP transfer reference, not on chain. No shape or hash change.
- v1.2 (2026-12-05): CIS reserve retry (#22). §7: `previewRun` gives `""` for a leg already accepted, and `executeRun` returns (not throws) a reserve failure after the batch is accepted. §8: step 0r lets a `partially_failed` run whose only failed leg is the reserve be previewed again with the same `cis-` reference and paid with `payoutToken: ""`. Step 5 keeps the status `executeRun` returns. §9 preview and pay accept a reserve retry. §7 also names the factory `createKitPay` and `fees: null`. The golden hash is unchanged.
- v1.4 (2026-12-05): §5b adds a second scenario, week 2026-W51 with Worker C on 30% CIS (`unregistered`) beside Worker A on 20%; §1 names which `cis_status` gives which rate. 30 was already allowed in §1/§2 and handled by §3, so no shape, rounding or hash change; the §5 golden run is unchanged.
