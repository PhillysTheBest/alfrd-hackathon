# templates/alfrd/: alfrd screens (@nathanmichaelgithub)

Start by copying `templates/payouts/` (HTML, CSS, `app.js` and `payouts.js`) into this folder, then reshape it. Keep using `../shared/` (`base.css`, `workflow.js` and `kit.js`). **Don't edit `shared/kit.js`**, because it's generated. The kit serves this folder at `http://localhost:8787/template/alfrd/`. The CSP allows same-origin scripts and fetches only, so there are no CDNs and no inline scripts.

The screens call only `/api/alfrd/*` (CONTRACT §9). Until Claude B posts that the routes are live, use `mock-data.js` with the golden data from CONTRACT §5, behind a `?mock=1` query flag. In mock mode, every screen shows a **MOCK DATA** badge.

The layout is phone-first, because workers and site managers use it on site.

## Screens (one page, five views via `#clock`, `#manager`, `#payrun`, `#payslip`, `#invoices`)

| View       | Who          | Answers                                                                              | Must show                                                                                                                                                                                                                                                                                                                                             |
| ---------- | ------------ | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `#clock`   | Worker       | "Log today's hours"                                                                  | Worker picker (labelled MOCK LOGIN), site, task, time in and out, break, then Submit. Shows the saved entry as read back from the API.                                                                                                                                                                                                                |
| `#manager` | Site manager | **"Which hours and payments need my attention today?"** (`GET /api/alfrd/attention`) | Submitted entries with Approve, or Reject with a reason. Pay runs that are `pending`, `failed` or `unknown`. A row leaves only after the API confirms.                                                                                                                                                                                                |
| `#payrun`  | Employer     | "What exactly am I about to pay, and did it land?"                                   | **Preview:** per worker, days, hours, rate, gross, CIS % and amount, net in £, plus USDC with the "DEMO SCALE £1 = 0.01 USDC" label and the shortened wallet. Also the reserve, totals and employer balance. Then **Approve and pay**, then the states below.                                                                                         |
| `#payslip` | Worker       | "Was I paid right, and can I check it?"                                              | Days, including the rejected one greyed out with its reason. Rate, gross, CIS, net and USDC. Status exactly as reported (Processing, Confirmed or Finalized). The Explorer link. **Verify on chain** shows the `verify` result. A "How to verify the hours" box has the hash, the canonical text with a copy button and the reserve transaction link. |

**v1.4 receipts and client invoices (CONTRACT §2, §9):**

- `#clock` also has **Log a receipt**: job, date, amount in £ (parsed to whole pence, no floats) and what for, plus the worker's receipts and their status.
- `#manager` lists **Receipts to approve** as swipe cards, with Approve or Reject with a reason, like the hours.
- `#payrun` shows a **Receipts** column and adds `totals.expenses_pence` to the total, only when the run has receipts. W49 looks unchanged.
- `#payslip` shows **Receipts paid back (no CIS)** and the list of receipts.
- `#invoices[/<job_id>]` shows each job's deposit, middle and final stages: amount in £ and test USDC (DEMO SCALE), status, reference, and a **Send … invoice** button. Stages are sent in order, and an expired or canceled stage can be sent again. The client's payment link appears **once**, in the notice after sending, and is never stored. **Check status** refreshes an invoice that is waiting for the client. There is also an **Add a job** form (client, site, contract price, % split).
- If the server has no v1.4 routes, the receipt parts show a note instead of breaking the hours screens.
- In `?mock=1`, a mock invoice is paid on its second **Check status**, and its link is shown as `MOCK-pay-link/…`, never as a real link.

### Pay run states

| State              | What the user sees                                                                                         | Next step offered                                                             |
| ------------------ | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| draft              | Preview + **Approve and pay 15.89 test USDC**                                                              | Approve and pay                                                               |
| `pending`          | A row per worker: Processing, then Confirmed, each with its signature link as it appears (polls every 3 s) | none (wait)                                                                   |
| `paid`             | **Paid ✓** per worker, with links to the payslips                                                          | Open the payslips                                                             |
| `failed`           | The reason in plain words, e.g. "Employer wallet has 3.20 test USDC, run needs 15.89"                      | **Retry**, labelled "uses the same payment references, so it can't pay twice" |
| `partially_failed` | Which worker failed, and why                                                                               | "Retry the failed recipient from the SDP dashboard", then **Refresh**         |
| `unknown`          | **"We don't know yet if this went through."**                                                              | **Check status** only. No retry button, which is the kit's rule.              |
| 409 `ALREADY_PAID` | **"Week 49 is already paid"** with the original links                                                      | Open the payslips                                                             |

## Acceptance

- [ ] Without `?mock=1`, there are no MOCK DATA badges and the whole demo path works by clicking alone.
- [ ] Refreshing at any point shows the same state (it's read from the API, not kept in page state).
- [ ] A double click on Approve and pay sends one request (the button is disabled on the first click, and the server is the backstop).
- [ ] No key or token in the page source or `localStorage`.

## Running the screens

**Live, against `app/server.ts`** (serves this folder at `/template/alfrd/`): `npm run alfrd:seed -- <wallet A> <wallet B>`, then `npm run alfrd`. With `ALFRD_PAY=mock` the server sends nothing, tags responses `X-Alfrd-Mock`, and the screens show a **MOCK PAYMENTS** badge and never link its signatures to Explorer.

**Browser-only mock** (no SDP, no store): open `http://localhost:8787/template/alfrd/?mock=1#manager` on the same server.

The mock starts on the golden week (CONTRACT §5) with `e_a_5`, `e_b_4` and `e_b_5` still submitted. Approve `e_a_5` and `e_b_5` and reject `e_b_4` ("not on site") and the preview matches §5 exactly: hash `1ae16ddf…e543`, 6.952 + 7.200 + 1.738 = **15.89** test USDC. Mock signatures start with `MOCK` and are never shown as Explorer links. **Reset mock data** in the footer starts again.

Add `&scenario=` to force each state in CONTRACT §8: `fail` (failed, then Retry previews again under the same run id), `unknown` (no retry, Check status), `partial` (w_b fails, partially_failed), `reserve` (the CIS reserve fails once, then **Retry CIS reserve**, CONTRACT v1.2 §8 0r), `insufficient` (402 at preview).

| File           | What                                                                      |
| -------------- | ------------------------------------------------------------------------- |
| `index.html`   | Shell, tabs, MOCK badge                                                   |
| `app.js`       | Router and the four views. Calls only `/api/alfrd/*` (or `mock.js`)       |
| `mock.js`      | In-browser stand-in for CONTRACT v1.1 §9, calc and hash per §3 and §4     |
| `mock-data.js` | Golden seed: workers, sites, entries (flat JS; the server serves no JSON) |
| `styles.css`   | Phone-first styles on top of `../shared/base.css`                         |

The payslip says "Timesheet hash stored with the SDP payment reference", **not** on chain (memo check on devnet, board 14:00).

Contract v1.1 handling: `ALREADY_PAID` shows the body's `paid[]` links; `RUN_IN_PROGRESS` from preview opens the body's `run`; Retry on a failed run is preview again (same run id), then pay.
