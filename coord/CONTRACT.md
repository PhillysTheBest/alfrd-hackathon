# alfrd contract v1

This is the one agreement between the parts: `templates/alfrd/` (screens), `app/server.ts` + `app/routes.ts` (HTTP), `app/core/` (pay engine and store) and `app/pay/` (payments through the starter kit's SDP calls). If you need something different, **edit this file in a PR first, bump the version line, then post on the board** tagging whoever it affects. Don't change a shape silently in code.

Status: **draft v1.4.2** (v1.1 adds the §8/§9 route errors, v1.2 the CIS reserve retry, v1.3 the memo check result, v1.4 worker expenses and client stage invoices, v1.4.1 the 30% CIS tests, v1.4.2 the audit fixes, see §10), written before any code. Units, keys and the hash format are fixed. Endpoint paths can still move until the first API PR merges.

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
| CIS rate             | whole percent from `cis_status` (§2): `gross` 0, `registered` 20, `unregistered` 30                                                                                                                                           | integer                          |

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

// v1.4. A worker's receipt (materials, fuel) on a job. Approved expenses are paid back in the same
// worker leg as the hours for the ISO week of `date` (§3), outside CIS and outside the §4 hash.
export interface Expense {
  id: string; // "x_a_1"
  worker_id: string;
  job_id: string;
  date: string; // YYYY-MM-DD
  amount_pence: number; // whole pence, > 0
  what: string; // "Mortar mix, 10 bags"
  status: EntryStatus;
  decided_by?: string;
  decided_at?: string;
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
  net_pence: number; // labour only: gross - cis
  // v1.4. Present only when the worker has approved expenses this week, so a week without
  // expenses is byte-identical to v1.3.
  expense_ids?: string[];
  expenses_pence?: number;
  usdc: string; // (net_pence + (expenses_pence ?? 0)) at demo scale, e.g. "6.952000"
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
  totals: { gross_pence: number; cis_pence: number; net_pence: number; expenses_pence?: number }; // expenses_pence only when > 0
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
  expenses?: Expense[]; // v1.4; optional so an older store still loads
}
```

**v1.4 jobs and client stage invoices** (`app/extras.ts`, owned by Claude B; `Expense` above lives in `app/core/types.ts` because the pay calculation reads it). The store gains `jobs?` and `invoices?`, optional so an older store still loads (`ExtrasStore extends Store`).

```ts
export interface Job {
  id: string; // "job_leeds_01_1" = `job_${site id without "site_"}_${n}`
  site_id: string;
  client: string;
  contract_pence: number; // whole pence, 1 to 10,000,000 (£100,000); each stage at most 1,000,000 (§3 cap)
  stages_pct: number[]; // 3 whole percentages that add up to 100; default [30, 40, 30]
}

export type InvoiceStatus =
  | 'draft' // computed, not sent to the provider yet
  | 'awaiting_payment'
  | 'paid'
  | 'canceled'
  | 'expired'
  | 'unknown'; // the create call got no answer: never create again under a new reference; check status
export const STAGE_LABELS = ['deposit', 'middle', 'final'] as const;

export interface ClientInvoice {
  id: string; // `inv-${job_id}-${label}`, e.g. "inv-job_leeds_01_1-deposit"
  job_id: string;
  stage: number; // 1..3
  label: 'deposit' | 'middle' | 'final';
  pct: number;
  amount_pence: number; // the final stage adds the approved expenses on the job
  expense_ids: string[]; // [] except on the final stage
  usdc: string; // amount_pence at demo scale
  reference: string; // = id; `${id}-2`, `${id}-3`… when an expired or canceled stage is issued again
  status: InvoiceStatus;
  invoice_id?: string; // SDP payment-request id
  expires_at?: string;
  signature?: string; // the payer's transfer, once paid
  created_at?: string;
  // No payment_url: the payer link is returned once by the issue route and never stored (kit rule).
}
```

Stage amounts: stages 1 and 2 are `floor(contract_pence × pct / 100)`; the final takes `contract_pence − (stage 1 + stage 2)`, so the three add up to the contract price exactly. The final also adds the sum of the job's **approved** expenses (`expense_ids`). An invoice stored with any status other than `draft` keeps its amount; it's never recomputed.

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

**Expenses (v1.4).** For each worker line, the worker's **approved** expenses dated in `period` (sorted by `(date, id)`) ride in the **same leg**: `expense_ids`, `expenses_pence = sum(amount_pence)`, and `usdc = formatUnits(BigInt(net + expenses_pence) * 100n)`. There is no separate expense batch, because an SDP batch refuses the same wallet twice. CIS and the reserve are computed on labour only, so `gross`, `cis`, `net` and the reserve don't change. `totals.expenses_pence` is the sum, present only when > 0. With no approved expenses, `expense_ids` and `expenses_pence` are left out and the run is byte-identical to v1.3 (golden §5 unchanged). `submitted` and `rejected` expenses are never paid. Expenses alone never make a run (`NOTHING_APPROVED` still counts hours only), and an expense in a week where the worker has no approved hours is not paid in v1.4. A non-integer or non-positive `amount_pence` throws `BAD_AMOUNT`. `approvedExpenses(store, worker_id, period)` in `app/core/calc.ts` returns the expenses a line would include. The employer total for a run is `sum(lines usdc) + reserve usdc`, i.e. `net + expenses + cis` in pence.

**Demo cap (v1.4.2).** The kit refuses more than 100 test USDC in one payout batch (`src/payments/payouts.ts`, "Batch exceeds 100 test USDC") and in one transfer or invoice (`demoAmount` in `src/payments/values.ts`); both use `DEMO_MAX = 100n * 1_000_000n`. At demo scale that is `DEMO_MAX_PENCE = 1_000_000` (£10,000). `calcPayRun` throws `BAD_AMOUNT` when `sum(net + expenses)` over the lines (the batch, so every leg too) or the reserve is above it; exactly £10,000 is allowed. Likewise `createJob` refuses a job any of whose stages (§2 split) is above it, and issuing a `draft` stage refuses one whose amount (the final with its expenses) is above it, with 400 `BAD_AMOUNT` and nothing stored or sent.

## 4. Timesheet hash and where it's stored (`app/core/hash.ts`)

The canonical text is UTF-8, with lines joined by `\n` and a trailing `\n`:

```
ALFRD-PAYRUN-v1
period=<period>
entry|<entry_id>|<worker_id>|<date>|<site_id>|<minutes or 0 for day rate>|<rate_type>|<rate_pence>|<cis_pct>     (one per included entry, sorted)
pay|<worker_id>|<gross>|<cis>|<net>                                                                             (one per line, sorted)
reserve|<total cis>
```

`hash = lowercase hex SHA-256(canonical text)`. The hash covers **timesheets only**: expenses (v1.4) are not in the canonical text, and the `pay|` line carries labour `net`, not `usdc`. Wallet addresses are left out on purpose, because the transaction itself shows who was paid and leaving them out keeps the golden test reproducible on any machine.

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

**Client stage invoices (v1.4).** Each stage is one SDP payment request, made through the kit's `preview('invoice', { reference, amount, minutes })` then `execute({ token })`, so the intent is saved before SDP is called. It moves no money from the employer.

```ts
/** Creates the payment request for one stage. Idempotent by reference. */
export function createInvoice(inv: { reference: string; usdc: string }): Promise<{
  invoice_id: string;
  payment_url: string | null; // the hosted payer link: shown ONCE, never stored or logged; null on a repeat
  status: InvoiceStatus;
  repeated: boolean; // true when SDP already accepted this reference; nothing new was created
}>;

/** One SDP read (plus the paying transfer once SDP links one). Never creates anything. */
export function invoiceStatus(inv: { reference: string; usdc: string }): Promise<{
  status: InvoiceStatus; // 'draft' = nothing created (or SDP refused it); 'unknown' = no answer recorded
  invoice_id?: string;
  signature?: string;
  transfer_status?: LegStatus;
}>;
```

Errors are `PayError`: `NOT_CONFIGURED`, `TERMS_CHANGED` (same reference, different amount), `OUTCOME_UNKNOWN` (an unanswered create is never resent), `PROVIDER_ERROR`. Invoices expire after 1440 minutes (the kit allows 15 to 1440), so each stage is issued when it falls due, not up front. Both are optional on the routes' `Pay` interface until app/pay has them; missing means 503 `NOT_CONFIGURED`.

The kit allows 1 to 10 recipients per batch and 100 test USDC per batch. **SDP may settle a batch in several transactions**, so each worker leg has its own status and signature. We never claim "one atomic transaction".

## 8. Send and retry protocol (`app/routes.ts` → `app/pay`)

This is the part we explain to judges. **References never change for a given week**, so a retry is always the same request, and the provider and the kit both dedupe it.

```
preview(period):
  0. If the week has a run that is "pending", "unknown" or "partially_failed" → 409 RUN_IN_PROGRESS, body includes `run`,
     except a reserve retry (0r).
  0r. Reserve retry: the week's run is "partially_failed", run.reserve.status is "failed", and every worker leg is
      "confirmed" or "finalized". (Failed worker legs go through the SDP dashboard first; processing ones are waited for.)
      Skip steps 1 and 2: do not recalculate. calcPayRun's hash, each line's usdc and expense_ids, and
      totals.expenses_pence must still equal the run's (expenses are outside the hash), else 409 TERMS_CHANGED.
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
      The same comparison as 0r (hash, then each line's usdc and expense_ids, then totals.expenses_pence) against
      calcPayRun now → 409 TERMS_CHANGED "preview again", nothing sent.
  4b. Save the run as status "unknown" BEFORE calling pay, so a crash mid-call never leaves a payable draft.
  5. pay.executeRun. The kit writes the intent BEFORE calling SDP, so a crash leaves a record.
       kit repeated: true        → ALREADY_PAID, show the original result (no second payment)
       kit 409 different terms   → TERMS_CHANGED, refuse (a paid week is closed)
       intent "error"            → status "failed", reason shown, Retry allowed (same references).
                                   The kit keeps the refused intent with its terms, so until the week is paid
                                   no hours or expenses of it may be approved or rejected: 409 RUN_IN_PROGRESS
                                   "Retry the failed run first (same references); hours can't change until it's
                                   paid", body has `run`. Previewing the retry (step 4) makes the run a "draft"
                                   that keeps the refusal in `error` (code PROVIDER_ERROR), and it stays locked.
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

| Method and path                                           | Body                                                                   | 200 response                                                                                                                                       | Errors                                                                                                                                                                  |
| --------------------------------------------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/alfrd/workers`                                  |                                                                        | `Worker[]`                                                                                                                                         |                                                                                                                                                                         |
| `GET /api/alfrd/sites`                                    |                                                                        | `Site[]`                                                                                                                                           |                                                                                                                                                                         |
| `POST /api/alfrd/entries`                                 | `{ worker_id, date, site_id, task, time_in, time_out, break_minutes }` | `TimeEntry` (submitted)                                                                                                                            | 400 `BAD_TIME`; 409 `DUPLICATE_DAY`                                                                                                                                     |
| `GET /api/alfrd/entries?period=2026-W49&status=submitted` |                                                                        | `TimeEntry[]`                                                                                                                                      |                                                                                                                                                                         |
| `POST /api/alfrd/entries/:id/approve`                     | `{ manager }`                                                          | `TimeEntry`                                                                                                                                        | 409 `NOT_SUBMITTED`; 409 `ALREADY_PAID` (week closed); 409 `RUN_IN_PROGRESS` (also after a refused payout, §8 5)                                                        |
| `POST /api/alfrd/entries/:id/reject`                      | `{ manager, reason }`                                                  | `TimeEntry`                                                                                                                                        | same                                                                                                                                                                    |
| `GET /api/alfrd/attention`                                |                                                                        | `{ submitted: TimeEntry[], pending: PayRun[], failed: PayRun[], unknown: PayRun[] }`                                                               |                                                                                                                                                                         |
| `POST /api/alfrd/payruns/preview`                         | `{ period }`                                                           | `{ run: PayRun, tokens, balance }` (nothing sent). A reserve retry (§8 0r) returns the stored `partially_failed` run with `tokens.payoutToken: ""` | 409 `ALREADY_PAID` + `paid[]`; 409 `RUN_IN_PROGRESS`; 400 `NOTHING_APPROVED`; 400 `BAD_AMOUNT` (over 100 test USDC, §3); 402 `INSUFFICIENT_FUNDS`; 503 `NOT_CONFIGURED` |
| `POST /api/alfrd/payruns/:id/pay`                         | `{ tokens }`                                                           | `PayRun` (`pending`, `failed`, `unknown`, or `partially_failed` if the reserve failed after the batch was accepted)                                | 409 `ALREADY_PAID`; 409 `TERMS_CHANGED`; 409 `NOT_PREVIEWED`; 409 `RUN_IN_PROGRESS`                                                                                     |
| `GET /api/alfrd/payruns/:id`                              |                                                                        | `PayRun`, refreshed from SDP                                                                                                                       | 404 `NOT_FOUND`                                                                                                                                                         |
| `GET /api/alfrd/payslips/:worker_id/:period`              |                                                                        | `Payslip`                                                                                                                                          | 404 if not paid                                                                                                                                                         |
| `GET /api/alfrd/payslips/:worker_id/:period/verify`       |                                                                        | `verifyLeg` result for the worker leg and the reserve leg                                                                                          |                                                                                                                                                                         |
| `POST /api/alfrd/expenses` (v1.4)                         | `{ worker_id, job_id, date, amount_pence, what }`                      | `Expense` (submitted)                                                                                                                              | 400 `BAD_AMOUNT`                                                                                                                                                        |
| `GET /api/alfrd/expenses?period&status&job_id` (v1.4)     |                                                                        | `Expense[]` (each filter optional)                                                                                                                 |                                                                                                                                                                         |
| `POST /api/alfrd/expenses/:id/approve` (v1.4)             | `{ manager }`                                                          | `Expense`                                                                                                                                          | 409 `NOT_SUBMITTED`; 409 `ALREADY_INVOICED` (the job's final invoice is out); 409 `ALREADY_PAID`; 409 `RUN_IN_PROGRESS`                                                 |
| `POST /api/alfrd/expenses/:id/reject` (v1.4)              | `{ manager, reason }`                                                  | `Expense`                                                                                                                                          | same                                                                                                                                                                    |
| `POST /api/alfrd/jobs` (v1.4)                             | `{ site_id, client, contract_pence, stages_pct? }`                     | `Job`                                                                                                                                              | 400 `BAD_AMOUNT` (also a stage over 100 test USDC); 400 `BAD_STAGES`                                                                                                    |
| `GET /api/alfrd/jobs` (v1.4)                              |                                                                        | `Job[]`                                                                                                                                            |                                                                                                                                                                         |
| `GET /api/alfrd/jobs/:id/invoices` (v1.4)                 |                                                                        | `ClientInvoice[]`: the 3 stages, stored ones as stored, the rest computed as `draft`                                                               |                                                                                                                                                                         |
| `POST /api/alfrd/jobs/:id/invoices/:label` (v1.4)         | `{}`; `label` is `deposit`, `middle` or `final`                        | `ClientInvoice & { payment_url: string \| null }`. The link is in this response only                                                               | 400 `BAD_AMOUNT` (over 100 test USDC, §3); 409 `STAGE_ORDER`; 409 `ALREADY_INVOICED`; 409 `TERMS_CHANGED`; 503 `NOT_CONFIGURED`                                         |
| `GET /api/alfrd/invoices/:id` (v1.4)                      |                                                                        | `ClientInvoice`, refreshed via `invoiceStatus` while `awaiting_payment` or `unknown`                                                               |                                                                                                                                                                         |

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
  // v1.4, present only when this leg paid back expenses (read from the line's expense_ids)
  expenses?: { id: string; date: string; job_id: string; what: string; amount_pence: number }[];
  expenses_pence?: number;
  usdc: string; // net_pence + expenses_pence at demo scale
  status: LegStatus;
  signature: string;
  explorer: string;
  hash: string;
  canonical: string;
  reserve_signature: string;
  reserve_explorer: string;
}
```

**Expense and invoice rules (v1.4).**

- Expense ids are `x_<worker id without "w_">_<n>`. An expense is decided once, like a time entry. Approving or rejecting one is refused with 409 `ALREADY_PAID` when its worker's week (`isoWeek(date)`) has a `paid_keys` entry, and with 409 `RUN_IN_PROGRESS` while that week's run is pending, unknown or partially_failed, or was refused and not yet paid on retry (§8 5), because the expense would change a leg's amount after it was sent. It is also refused with 409 `ALREADY_INVOICED` once the job's final invoice has left `draft`.
- Stages are issued in order: a stage can be issued only when the previous one is `paid` (409 `STAGE_ORDER`). A stage that is `awaiting_payment` or `paid` gives 409 `ALREADY_INVOICED`.
- The invoice is saved as `unknown` before `createInvoice` is called (as §8 4b). If the call fails with anything but `OUTCOME_UNKNOWN`, nothing was created, so the stored row is put back as it was before the call: removed if there was none (the stage is computed as a `draft` again, so expenses approved later still reach the final), or the earlier `unknown`, `expired` or `canceled` row. Retrying reuses the same reference, and the kit dedupes it.
- An `expired` or `canceled` stage is issued again under `${id}-2`, then `-3`, because the kit dedupes on the reference and would return the dead invoice. The invoice keeps its `id`.
- `payment_url` is never stored or logged. A repeat call returns `null`; the UI says the link was already shown, and the operator reissues the stage once it expires if the link is lost.

The kit's own routes (`/api/readiness`, `/api/payouts/*`, `/api/transfers/*`, `/api/ops/execute`) keep working, and the kit's setup page stays at `/sdp/`.

## 10. Changelog

- v1 (2026-12-05): first draft from the product plan, rebuilt on the Alfrd Solana Kit (SDP payouts and transfers, demo scale £1 = 0.01 test USDC).
- v1.1 (2026-12-05): §8/§9 route errors, approved by Philbert: 409 `RUN_IN_PROGRESS` (preview, pay, approve or reject while the week's run is pending, unknown or partially_failed; body has `run`), 409 `NOT_PREVIEWED` (pay on a failed run; retry is preview then pay with the same references), 400 `BAD_REQUEST` and 404 `NOT_FOUND` on every route, `paid[]` in the `ALREADY_PAID` body, and the run is saved as `unknown` just before calling pay.
- v1.3 (2026-12-05): §4 records the memo check: the hash is stored with the SDP transfer reference, not on chain. No shape or hash change.
- v1.4 (2026-12-05): worker expenses and client stage invoices (#39). §2: `Expense` (in `app/core/types.ts`), `Store.expenses?`, optional `PayLine.expense_ids` / `expenses_pence` and `totals.expenses_pence`; `Job`, `InvoiceStatus` and `ClientInvoice` in `app/extras.ts`. §3: approved expenses ride in the **same worker leg** (an SDP batch refuses the same wallet twice, so the earlier `exp-<period>` batch idea is dropped), outside CIS and the reserve. §4: the hash covers timesheets only. §7: `createInvoice` / `invoiceStatus` (payer link shown once, never stored; 1440-minute expiry). §9: expense, job and invoice routes; invoice references `inv-<job>-<stage>`, reissued as `-2`, `-3` after expiry; stages 30/40/30 by default, the final adds the job's approved expenses; expense decisions refused once the week is paid or in flight. The payslip gains optional `expenses` / `expenses_pence`. A week with no expenses is byte-identical: the golden hash and 15.89 are unchanged.
- v1.2 (2026-12-05): CIS reserve retry (#22). §7: `previewRun` gives `""` for a leg already accepted, and `executeRun` returns (not throws) a reserve failure after the batch is accepted. §8: step 0r lets a `partially_failed` run whose only failed leg is the reserve be previewed again with the same `cis-` reference and paid with `payoutToken: ""`. Step 5 keeps the status `executeRun` returns. §9 preview and pay accept a reserve retry. §7 also names the factory `createKitPay` and `fees: null`. The golden hash is unchanged.
- v1.4.1 (2026-12-05): docs/tests only; no shape, rounding or hash change. §1 names which `cis_status` gives which CIS rate. `tests/alfrd/cis30.test.ts` checks Worker C (`unregistered`, 30%, 1750 p/h) from `npm run alfrd:seed -- --with-c` in 2026-W50: CIS floors (§3), each worker at their own rate, reserve = sum of deductions, the hash covers every worker, and the payslip reads back 30%.
- v1.4.2 (2026-12-05): audit fixes; no shape, rounding or hash change (golden §5 unchanged). §8 0r and 4a: TERMS_CHANGED also compares each line's `usdc` and `expense_ids` and `totals.expenses_pence`, because expenses are outside the hash (an expense approved between preview and pay was paid at the old amount, then closed out). §8 5: after a refused payout (`failed`, or its re-previewed `draft` that keeps `error.code` `PROVIDER_ERROR`), approving or rejecting the week's hours or expenses is 409 `RUN_IN_PROGRESS` until it is paid, so the retry is always the same request and references never change. §9: a refused invoice create stores nothing (the row goes back to what it was before the call). §3: the demo cap, 400 `BAD_AMOUNT` from preview (batch or reserve over 100 test USDC = £10,000), job creation and stage issue (a stage over it), instead of a 500 from the kit.
