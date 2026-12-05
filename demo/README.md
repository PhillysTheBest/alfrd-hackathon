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

Each beat maps to the brief: a real job, show that it works, a second case, and what changes at scale. Screen only, no slides except the first 10 seconds.

| Time      | Screen                                                                                | Say                                                                                                                                                                                                                                                                                     |
| --------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0:00–0:15 | Title card, then 1 stat                                                               | "Dave is a CIS bricklayer. He worked five days on a Leeds site this week. His hours are on paper, and UK subcontractors wait 53 days on average to be paid. alfrd pays him for approved hours on Solana, with proof."                                                                   |
| 0:15–0:30 | `#clock` on a phone frame                                                             | Worker A submits Friday's hours. "Every day is logged on site, not reconstructed on Monday."                                                                                                                                                                                            |
| 0:30–0:45 | `#manager`                                                                            | "The site manager's one question: what needs my attention today?" Approve 4, reject one of Worker B's days with "not on site". "Nothing moves money until a human approves."                                                                                                            |
| 0:45–1:05 | `#payrun` preview                                                                     | "Here's exactly what will be paid: Dave £869 gross, £173.80 CIS set aside, £695.20 net. Worker B gets four days, not five. Shown in test USDC at demo scale." Click **Approve and pay**. Show **Pending**, then each worker's signature appearing.                                      |
| 1:05–1:20 | **Paid ✓**, then Explorer                                                             | "Both workers paid on Solana devnet in seconds, and the tax set aside in the same approval." In Explorer, open Dave's payment, then the reserve transfer with the hash in its memo.                                                                                                     |
| 1:20–1:35 | `#payslip`, **Verify on chain**                                                       | "Dave doesn't have to trust us. Verify reads the chain: right wallet, right amount. And the hash on his payslip matches the memo, so it's proof of which days he was paid for."                                                                                                         |
| 1:35–1:50 | Pay W49 again, then W50 with an unfunded wallet, fund it and retry (pre-recorded cut) | "Pay twice? Refused, with the original links. Wallet short? Refused before anything is sent. The retry reuses the same payment references, so it can't become a second payment. And if we ever can't tell whether a payment went through, we only offer Check status, never Pay again." |
| 1:50–2:00 | README proof table                                                                    | "First customer: a small subcontracting firm paying weekly. First thing to test with them: same-day GBP off-ramp and their monthly CIS return. Past 10 workers, a run splits into batches, each with a fixed reference."                                                                |

Recording rules: use a fresh browser profile and no terminal on screen. Make sure `.env`, the SDP dashboard API-keys page and any approval token are never visible. Do 2 dry runs before the real take.

## Judge Q&A (have these ready)

- **"Can you pay wages in crypto?"** "We target self-employed CIS subcontractors, who invoice for services, so this isn't wages. The stablecoin converts to pounds. We'd validate that with the first customer's accountant before real money moves." (Not legal advice.)
- **"Why Solana?"** "Multi-recipient settlement in seconds for a fraction of a penny, a public record anyone can check, and a memo that ties the payment to the evidence. Today the subcontractor waits 53 days."
- **"What stops a double payment?"** "Each week's payments have fixed references. The kit records the intent before calling the provider, refuses the same reference with different amounts, and returns the original result for a repeat. If an outcome is unknown, we check status rather than resend."
- **"Is it atomic?"** "No, and we don't claim it. A batch can settle in several transactions, so we show each worker's status separately, and only call it final when the network says finalized."
- **"What if the manager approves wrong hours?"** "A paid week is closed. A correction is a new entry in the next week, so the record of what was paid never changes."
- **"Is the data real?"** "The research numbers are from the sources in the README. The demo data is seeded and labelled. The transaction is real on devnet, and here's the link."

## Acceptance

- [ ] The video is at most 2:00 and covers all of: real job, working payment, Explorer, pending, repeat refused, failure and retry, scale and first customer.
- [ ] No keys, `.env` or seed phrases visible in any frame.
- [ ] The README proof table has the real signatures and the video link.
