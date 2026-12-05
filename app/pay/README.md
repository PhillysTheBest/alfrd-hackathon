# app/pay/: payments through the kit (@nkemkaakah)

This wraps the kit's SDP operations for alfrd (CONTRACT §7, §8). **It adds no new payment path.** Everything goes through `createOperations` (`examples/alfrd-kit/operations.ts`), which already saves an intent before each SDP call, locks per reference, refuses a reused reference with different terms, and returns `repeated: true` for one that's already accepted.

Read first: `docs/kit/AGENTS.md`, `docs/kit/README.md` (Setup, Payouts, Retrying safely), `src/payments/payouts.ts`, `transfers.ts`, `wallets.ts`, and `src/solana/transactions.ts`.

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
