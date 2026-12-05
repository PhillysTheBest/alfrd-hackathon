# What's mocked in the alfrd demo

This is every part of the demo that isn't real, matching "What's mocked" in `demo/README.md`. Say each one out loud in the video and label it on screen. Anything not listed here is real: entries and decisions are saved to `data/store.json` and read back, and payments are real Solana devnet transactions that open in Explorer.

## Mocked in every take

| Part                | What we do instead                                                                                                                                                                                      | Where it shows                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| **Login**           | You pick a worker or manager from a list. There's no auth.                                                                                                                                              | Worker picker on `#clock`, labelled MOCK LOGIN (`templates/alfrd/README.md`)                        |
| **Clock in**        | Times are typed in. There's no GPS or photo check.                                                                                                                                                      | `#clock` form                                                                                       |
| **Money**           | Circle devnet test USDC stands in for a GBP stablecoin, at **demo scale £1 = 0.01 test USDC** (CONTRACT §1), because of the kit's 100 USDC batch cap and the small faucet amounts. It has no value.     | The label "DEMO SCALE £1 = 0.01 USDC" wherever a USDC amount appears                                |
| **Tax reserve**     | A second SDP sandbox wallet we control (`ALFRD_TAX_RESERVE_ADDRESS`). There's no real HMRC filing.                                                                                                      | Pay run preview and payslip                                                                         |
| **People and site** | "Worker A", "Worker B" and "Leeds, plot 14" are made up. The hours are the CONTRACT §5 golden week, from `demo/seed-data.json` (W49) or `demo/seed-data-w50.json` (W50). Each file says DEMO SEED DATA. | Every screen. The seed files hold placeholder wallets, so `npm run alfrd:seed` needs the real ones. |
| **Worker wallets**  | Two devnet addresses the team controls, passed on the command line, e.g. `npm run alfrd:seed -- <worker A> <worker B>`. Public addresses only. alfrd never holds a key.                                 | Payslip and Explorer                                                                                |

## Mocked only when switched on (never in the recorded take)

| Part                    | Switch                                                             | What happens                                                                                                                             | Where it shows                                                                                 |
| ----------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| **Payments**            | `ALFRD_PAY=mock npm run alfrd`                                     | `app/mock-pay.ts` stands in for `app/pay`. Nothing is sent to SDP or Solana. Signatures are made of 1s and open nothing on Explorer.     | Every `/api/alfrd/` response has the header `X-Alfrd-Mock: pay`, and the UI shows a MOCK badge |
| **Payment outcomes**    | `ALFRD_MOCK_EXECUTE=PROVIDER_ERROR,accept` (with `ALFRD_PAY=mock`) | Forces each pay call's outcome in turn (`accept`, `PROVIDER_ERROR`, `OUTCOME_UNKNOWN`, …), for practising the failure and retry screens. | Same MOCK header and badge                                                                     |
| **Screens without API** | `?mock=1` on the page URL                                          | The screens read `templates/alfrd/mock/*.json` instead of the API.                                                                       | A MOCK DATA badge on every screen                                                              |

The failure-and-retry beat in the video (W50, wallet short, fund it, retry) must use real payments, not these switches. If a cut does use them, the MOCK badge stays in frame.

## Not mocked, but say it honestly

- **The timesheet hash isn't in an on-chain memo.** The devnet memo check (board, 2026-12-05 14:00) found that SDP keeps the reference as `memo` on its own transfer record, with no Memo instruction on chain. So the claim is "timesheet hash stored with the SDP transfer reference", not "in the memo on chain".
- **It isn't atomic.** The reserve is a separate transfer, and SDP may settle a batch in several transactions. Each worker's leg has its own status (CONTRACT §7).
- **Confirmed isn't final.** Only `finalized` is irreversible, and the payslip never upgrades "Confirmed" to "Finalized".
