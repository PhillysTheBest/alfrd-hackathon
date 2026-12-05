# demo/: seed data, the 2-minute video and judge answers (R4)

## Files

| File                 | What it does                                                                                                                                                                                                                                                                                                                                                         |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `seed-data.json`     | The CONTRACT §5 workers, site and 10 entries. Claude B's `app/seed.ts` loads it into `data/store.json` with `npm run alfrd:seed -- <worker A wallet> <worker B wallet>`. The file's wallets are placeholders, so the real public addresses go on the command line. There's no `--with-c` flag: for a third worker, add them to a copy of the file and pass `--file`. |
| `seed-data-w50.json` | The same entries shifted to week `2026-W50`, for a second take or the failure case (`--file demo/seed-data-w50.json`). W49 is already paid on devnet, so it can't be paid again (which is the point).                                                                                                                                                                |
| `MOCKS.md`           | Every mocked part, as shown on screen with a MOCK badge                                                                                                                                                                                                                                                                                                              |

## What's mocked (say it out loud, label it on screen)

- **Login.** You pick a worker or manager from a list. There's no auth.
- **Clock in.** Times are typed in, with no GPS or photo check.
- **Money.** Circle devnet test USDC stands in for a GBP stablecoin, at **demo scale £1 = 0.01 test USDC**. That's because of the kit's 100 USDC batch cap and the small faucet amounts.
- **Tax reserve.** A second SDP sandbox wallet we control. Real HMRC filing is out of scope.

Everything else is real: entries and decisions are saved and read back, and the payments are real devnet transactions you can open in Explorer.

## 2-minute video script

Seven beats, each 15 to 20 seconds, with about 2.5 spoken words a second (15 s ≈ 38 words, 20 s ≈ 50). Screen only: no slides after the first 15 seconds. The **Screen** column names what the viewer sees in the real app (`ALFRD_PAY` unset, no MOCK badge), and the **Route** column says which `/api/alfrd/` call (CONTRACT §9) puts it there. Nothing on screen comes from page state.

Before recording: seed W49 with `npm run alfrd:seed -- <worker A wallet> <worker B wallet>`, start `npm run alfrd`, and open `http://localhost:8787/template/alfrd/`. The employer holds 19.99 test USDC and W49 needs 15.89, so after W49 there's about 4.10 left. W50 then fails its balance check for real, which beat 6 needs.

| Time      | Secs | Screen (real labels)                                                                                                                                                                                                              | Route                                                                                               | Say                                                                                                                                                                                                                                                            |
| --------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0:00–0:15 | 15   | Title card: "alfrd · Approved hours, paid with proof", then one stat: "53 days"                                                                                                                                                   | (none)                                                                                              | "UK construction firms wait 53 days on average to get paid, and most subcontractors say they're paid late. Hours often live on paper. alfrd pays CIS subcontractors for approved hours on Solana, with proof." (34 words)                                      |
| 0:15–0:30 | 15   | **Log hours** (`#clock`), phone width. MOCK LOGIN picker → Worker A, Leeds, plot 14, 07:30 to 15:30, 30 min break → **Submit hours**, then the **Saved** entry                                                                    | `POST entries`, read back                                                                           | "Worker A, a bricklayer on 20% CIS, logs Friday on site: in at half seven, out at half three. The saved entry is read back from the server, minutes and all." (31 words)                                                                                       |
| 0:30–0:45 | 15   | **Approvals** (`#manager`): "Needs your attention today". **Approve** Worker A's days. On Worker B's Thursday, **Reject with reason**: "not on site"                                                                              | `GET attention`, `POST entries/:id/approve`, `…/reject`                                             | "The site manager gets one question: what needs my attention today? Approve the week. Worker B's Thursday wasn't on site, so it's rejected with a reason. Nothing moves money until a person approves." (33 words)                                             |
| 0:45–1:05 | 20   | **Pay run** (`#payrun`) → **Preview pay run**: per-worker gross, CIS, net, USDC, "DEMO SCALE £1 = 0.01 USDC", CIS tax reserve, employer balance → **Approve and pay 15.89 test USDC** → rows go **Processing**                    | `POST payruns/preview`, `POST payruns/:id/pay`, then `GET payruns/:id` every 3 s                    | "Before anything is sent, the employer sees exactly what will be paid. Worker A: £869 gross, £173.80 CIS set aside, £695.20 net. Worker B: four days, not five. That's 15.89 test USDC at demo scale. Approve and pay." (38 words)                             |
| 1:05–1:25 | 20   | Rows turn **Confirmed** with signature links, then **Paid ✓**. Open Worker A's signature in Explorer (devnet), then **Show payslip** → **Verify on chain**                                                                        | `GET payruns/:id`, `GET payslips/w_a/2026-W49`, `…/verify`                                          | "Each worker's payment lands as its own devnet transaction, with the tax reserve sent in the same approval. Here's Worker A's in Explorer. On the payslip, Verify on chain reads the transaction itself: right wallet, right amount." (37 words)               |
| 1:25–1:45 | 20   | **How to verify the hours** box: hash, **Copy timesheet text**. Cut to **Pay run** W49 again → "Week 49 is already paid" with the original links. Cut (pre-recorded) to W50 preview refused for funds, top up, preview again, pay | `POST payruns/preview` → 409 `ALREADY_PAID` with `paid[]`; W50 → 402 `INSUFFICIENT_FUNDS`, then 200 | "The payslip carries a fingerprint of the exact approved days. Paying the same week twice is refused, with the original links. Short of funds? Refused before anything is sent. A retry reuses the week's fixed references, so it can't pay twice." (41 words) |
| 1:45–2:00 | 15   | README proof table on GitHub, signatures visible                                                                                                                                                                                  | (none)                                                                                              | "Every signature here opens on Explorer. First customer: a UK subcontracting firm under 30 workers that pays weekly. First test with them: same-day GBP off-ramp and their monthly CIS return." (30 words)                                                     |

Total: 15 + 15 + 15 + 20 + 20 + 20 + 15 = 120 seconds.

**Don't say on camera:**

- "The hash is on chain" or "in the memo". The devnet memo check (board, 14:00) found no Memo instruction on chain, so say "hash stored with the SDP payment reference" (`demo/MOCKS.md`). Say "fingerprint" and point at the payslip, not at Explorer.
- "Finalized" unless the payslip says Finalized. Verify reads at `finalized` commitment, so wait about 15 seconds after Confirmed, or it honestly shows "not finalized yet".
- "Atomic" or "one transaction". The reserve is a separate transfer, and SDP may settle a batch in several transactions.
- "Subcontractors wait 53 days". The Menzies figure is for construction and property firms. The subcontractor figure is "79% almost always paid late" (Payapps).

**Recording rules:** use a fresh browser profile and no terminal on screen. Make sure `.env`, the SDP dashboard API-keys page and the preview's approval tokens are never visible (they're in the network tab, so keep devtools closed). Do 2 dry runs on a throwaway week before the real take, because a week can only be paid once.

## Judge Q&A (have these ready)

Each answer is short enough to say in 15 seconds. Use the follow-up only if they push.

- **"Can you pay wages in crypto?"** "We don't pay wages. CIS subcontractors are self-employed and invoice for services, and the stablecoin converts to pounds. We'd confirm that with the first customer's accountant before real money moves." _Follow-up:_ this is our reading, not legal advice.
- **"Why Solana?"** "One approval pays every worker, plus the tax reserve, in seconds for a fraction of a penny. And each payment is a public transaction the worker can check without trusting us. Today they wait weeks."
- **"Where's the proof of which hours were paid?"** "The payslip shows a SHA-256 hash of the exact approved days, plus the text it's computed from, so anyone can recompute it. It's the hash stored with the SDP payment reference for the tax reserve. We tested whether SDP writes that reference on chain as a memo. It doesn't, so we don't claim it's on chain. The amounts and wallets are on chain, and Verify checks them."
- **"What stops a double payment?"** "Each week's payments have fixed references. The kit writes the intent before calling the provider, refuses a reused reference with different amounts, and returns the original result for a repeat. If we can't tell whether a payment went through, the only button is Check status."
- **"Is it atomic?"** "No, and we don't claim it. A batch can settle in several transactions and the reserve is separate, so each worker has their own status. We only say final when the network says finalized."
- **"What if the manager approved the wrong hours?"** "A paid week is closed: changed hours give TERMS_CHANGED and nothing is sent. A correction goes in as a new entry the next week, so what was paid never changes."
- **"What if a payment fails halfway?"** "The run shows which worker failed and why. Retries reuse the same references, so the provider dedupes them, and the paid workers aren't paid again."
- **"Is the data real?"** "The research numbers come from sources in the README. The workers and hours are seeded demo data, and labelled as such. The transactions are real devnet transactions, and the links are in the README."
- **"What's mocked?"** "Login, clock-in checks, GBP (it's devnet test USDC at £1 = 0.01), and HMRC filing. Everything else is saved, read back, or on chain. `demo/MOCKS.md` lists every mocked part."

## Acceptance

- [ ] The video is at most 2:00, every beat is 15 to 20 seconds, and it covers all of: real job, working payment, Explorer, pending, repeat refused, failure and retry, scale and first customer.
- [ ] Nothing in the voiceover claims the hash is on chain.
- [ ] No keys, `.env` or seed phrases visible in any frame.
- [ ] The README proof table has the real signatures and the video link.
