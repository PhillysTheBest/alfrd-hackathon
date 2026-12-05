# app/pay/: payments through the kit (@nkemkaakah)

This wraps the kit's SDP operations for alfrd (CONTRACT §7, §8). **It adds no new payment path.** Everything goes through `createOperations` (`examples/alfrd-kit/operations.ts`), which already saves an intent before each SDP call, locks per reference, refuses a reused reference with different terms, and returns `repeated: true` for one that's already accepted.

Read first: `docs/kit/AGENTS.md`, `docs/kit/README.md` (Setup, Payouts, Retrying safely), `src/payments/payouts.ts`, `transfers.ts`, `wallets.ts`, and `src/solana/transactions.ts`.

## Using it

```ts
import { createKitPay } from './pay/index.ts';
// Share one intent store with the kit handler, so both see the same records in runs/.
const pay = createKitPay({ client, wallet, projectId, intents });
```

`pay` matches the `Pay` interface in `app/routes.ts`. Every error is a `PayError` with a `code` from `PayErrorCode`.

| Call                       | Sends? | Notes                                                                                                                                                                                                                                                                                                                                   |
| -------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `previewRun(run)`          | no     | Checks the balance against the legs still to send. A leg with nothing to send (already accepted by SDP, or the reserve when the week has no CIS) gets the token `''` (CONTRACT §7).                                                                                                                                                     |
| `executeRun(run, tokens)`  | yes    | Payout first, then the reserve. Throws when nothing was accepted. Once the batch is accepted, a reserve problem is recorded on the run (`partially_failed` or `unknown`) instead of being thrown.                                                                                                                                       |
| `refreshRun(run)`          | no     | One SDP read per leg, no chain RPC. A leg is never reported confirmed without a signature. Core's `settleRun` then sets the run status and writes `paid_keys`.                                                                                                                                                                          |
| `verifyLeg(sig, to, usdc)` | no     | Chain check through `inspectTransaction`. A transaction that isn't finalized yet comes back as `matchesExpected: false` with `not_finalized`.                                                                                                                                                                                           |
| `createInvoice(inv)`       | yes    | CONTRACT v1.4. One SDP payment request per invoice stage (`inv.reference`, `inv.usdc`), through the kit's preview and execute. Same reference again: `repeated: true`, nothing new, and `payment_url: null` (the kit shows the payer link once and never stores it). Unknown outcome is never resent. Expires after 24 h (kit maximum). |
| `invoiceStatus(inv)`       | no     | One SDP read, plus the paying transfer once SDP links it. `draft` when nothing was created (or SDP refused it), `unknown` while an answer is missing. Returns `signature` and `transfer_status` once paid.                                                                                                                              |

Retry rules: references never change for a week. An intent whose outcome is unknown (or left `submitted` by a crash) is checked, never resent. An expired approval is `PROVIDER_ERROR`, so preview again. Tests: `tests/alfrd/pay.test.ts` (offline, fake SDP, no network).

## Devnet status (2026-12-05)

- Employer wallet `5oCWttoveGUk9JRrhWrM1QZ6BSpxod1GVL7wTzC8fNpu` (SDP custody, funded from the Circle faucet). Tax reserve `ADar8Hz5cQeyctNZnyj9efwoVsCPv452yHvRL23Z5gA9`.
- Memo check: **not on chain.** The `cis-test-001` transfer ([Explorer](https://explorer.solana.com/tx/5wKrU8Lxcvyfu7zMRbGAJDp9X6HpBfPm5xKfSQkVeRxBmhe4sGrjH9LnSkTr2vE47Y65NEcKpvGL76R7x4GHMw3y?cluster=devnet)) has no Memo instruction. SDP stores the reference as `memo` on its own transfer record only, so the timesheet hash is "stored with the SDP transfer reference".
- Run live payments from one machine. The kit's intents in `runs/` are local, and they are what refuses a repeat or a resend.

## Steps, in order

1. **Setup and funding** (20 min, once for the team).
   - Follow `npm run guide`, then `/sdp/`: sandbox project, API key (in `.env` only), employer wallet. `SDP_WALLET_ID` is the **custody ID** (`cwlt_…`).
   - Fund the employer with about 20 test USDC (faucet.circle.com, Solana devnet) and a little SOL (faucet.solana.com). One golden run needs 15.89.
   - Tax reserve: `npm run setup -- wallet privy alfrd-tax-reserve`, check the preview, then rerun with `--execute`. Put its **public address** in `ALFRD_TAX_RESERVE_ADDRESS`.
   - Worker wallets: any two devnet addresses the team controls (e.g. two Phantom accounts on devnet). Public addresses only.
   - `npm run setup -- check` must end with `Next: Ready`. Post the employer, reserve and worker **addresses** on the board. Never post keys.
2. **Memo check** (10 min, decides a claim in the pitch). Run `npm run quickstart -- cis-test-001 <reserve address> 0.01`, review the preview, then add `--execute`. Open the Explorer link. Does the transaction show a Memo instruction with `cis-test-001`?
   - Yes: post `memo check: on chain`. The hash goes in the reserve reference, as in CONTRACT §4.
   - No: post `memo check: NOT on chain`. Claude A and the lead change the claim to "hash stored with the SDP reference", and the demo says so.
3. **`index.ts`** (40 min). Implement `previewRun`, `executeRun`, `refreshRun` and `verifyLeg` as typed in CONTRACT §7, taking the kit's `operations` object, `client` and `wallet` as injected arguments.
   - Batch: `operations.preview('payout', { reference: run.payout_reference, recipients: run.lines.map(l => ({ reference: l.reference, destination: l.wallet, amount: l.usdc })) })`.
   - Reserve: `operations.preview('transfer', { reference: run.reserve.reference, destination: run.reserve.wallet, amount: run.reserve.usdc })`. Skip it if the CIS total is 0.
   - Before either preview, check `balance(client, wallet)` against the total, and throw `INSUFFICIENT_FUNDS` with both numbers.
   - Execute the payout first, then the reserve. Map the kit's results to `PayErrorCode`: `repeated: true` → `ALREADY_PAID`, 409 different terms → `TERMS_CHANGED`, intent `unknown` → `OUTCOME_UNKNOWN`, intent `error` → `PROVIDER_ERROR`.
   - `refreshRun`: `getPayout(client, batch_id)` gives each recipient's status and transfer, and `getTransfer` gives the signature. Do the same for the reserve. **Never send from refresh.**
   - `verifyLeg`: `inspectTransaction(sig, { destination, amount })`, returning `matchesExpected`, `rejections` and `explorer(sig)`.
4. **Offline tests** (20 min) in `tests/alfrd/pay.test.ts` with a fake `operations` and a fake client, following the kit's style in `tests/helpers/fake-sdp.ts`. **Never spend test funds in tests.**

## Acceptance

- [ ] Tests: a repeat gives `ALREADY_PAID` with no second execute call. An unknown outcome gives `OUTCOME_UNKNOWN`, and nothing calls execute again. A provider error followed by a retry calls execute again with **identical references**.
- [ ] Live (with the lead's go-ahead): the golden run gives a batch with 2 recipients at `6.952000` and `7.200000`, plus a reserve transfer of `1.738000`. Each has a signature that opens on Explorer.
- [ ] `npm run inspect -- <worker A sig> <worker A address> 6.952000` reports `matchesExpected: true`.
- [ ] Running the golden run a second time sends nothing new (the employer's transaction list on Explorer is unchanged).
- [ ] No key, token or `.env` value in any log, board post, commit or recording.
