# alfrd pitch: one page

**One line:** Construction subcontractors wait weeks to be paid for hours that were often tracked on paper. alfrd pays them for the hours a site manager approved, on Solana, with proof.

**Track:** Money That Moves (Solana × Superteam UK). Devnet, test USDC, demo scale £1 = 0.01 test USDC.

The criteria below come from `coord/CONTEXT.md`. Check them against the handbook's rules page (`/handbook/rules`) before the final cut.

## The five criteria and what we show for each

| Criterion                           | Our claim, in one sentence                                                                                                                                 | What the judge sees (video time)                                                                                                                                                                | Backing                                                                                                                                                        | Don't overclaim                                                                                                                                |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. Real-world importance**        | UK construction pays late on paper hours, and CIS subcontractors carry the cost.                                                                           | The opening stat (0:00), then a real-shaped week: a bricklayer, a site manager, a rejected day (0:15–0:45).                                                                                     | README Part 1: Menzies (53 days, construction and property firms), Payapps (79% of subcontractors almost always paid late), Causeway (60% on paper).           | The 53 days is firms, not subcontractors. The US 10–15% timesheet error rate is US data.                                                       |
| **2. Quality of the prototype**     | One pay run works end to end on devnet, including the parts that go wrong.                                                                                 | Preview, then Approve and pay, Processing, Confirmed, Paid ✓, Explorer, Verify on chain (0:45–1:25). Repeat refused with the original links, and a run refused for funds then paid (1:25–1:45). | Every status is read back from the store or the chain. Anything mocked has a MOCK badge (`demo/MOCKS.md`). The proof table in the README has the signatures.   | Login, clock-in checks, GBP and HMRC filing are mocked. Say so if asked.                                                                       |
| **3. Originality**                  | Pay is tied to approved hours: the payslip carries a fingerprint of the exact days, and CIS tax is set aside in the same approval, not as a monthly chore. | The payslip's "How to verify the hours" box, with the hash and Copy timesheet text, and the CIS tax reserve line in the preview (1:25, 0:45).                                                   | CONTRACT §4: a SHA-256 of a canonical text anyone can recompute. The reserve transfer's reference is `cis-<week>-<hash>`.                                      | The hash is stored with the SDP transfer reference, **not on chain**: the memo check found no Memo instruction. Never say "in the memo".       |
| **4. Technical and research depth** | A week's payment references never change, so a retry is the same request and can't become a second payment. An unknown outcome is checked, never resent.   | The repeat refusal and the funds refusal (1:25–1:45). In Q&A, the four states: processing, confirmed, finalized, failed.                                                                        | CONTRACT §8. The kit writes the intent before calling SDP, locks per reference and refuses changed terms (409). Offline tests cover repeat, unknown and retry. | Not atomic: a batch may settle in several transactions, and the reserve is separate. Only finalized is irreversible. Never claim exactly-once. |
| **5. Commercial potential**         | A UK subcontracting firm with under 30 CIS workers that pays weekly can use this.                                                                          | The close (1:45–2:00): first customer, first constraint, and the proof table.                                                                                                                   | README "First customer" and "What changes to support more workers": batches of up to 10, each with its own fixed reference.                                    | Off-ramp and HMRC are open questions we name, not solved. We'd run a shadow week in GBP first.                                                 |

## Flow on stage (if there's a live slot instead of the video)

1. **Problem (20 s):** the 53-day stat and a paper timesheet.
2. **Demo (90 s):** the video's beats 2 to 6, live, on a week that hasn't been paid yet.
3. **Why it's safe (20 s):** fixed references, intent before send, Check status rather than resend.
4. **Ask (10 s):** a first customer: a small subcontracting firm, plus their accountant for the CIS return.

## Three answers to have word-perfect

- **Not wages:** CIS subcontractors invoice for services. (Our reading, not legal advice.)
- **Not on chain:** timesheet hash stored with the SDP payment reference. The amounts and wallets are on chain, and Verify checks them.
- **Not atomic:** each worker has their own status, and only finalized is final.

The full Q&A is in `demo/README.md`.
