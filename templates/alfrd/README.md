# templates/alfrd/: alfrd screens (@nathanmichaelgithub)

Start by copying `templates/payouts/` (HTML, CSS, `app.js` and `payouts.js`) into this folder, then reshape it. Keep using `../shared/` (`base.css`, `workflow.js` and `kit.js`). **Don't edit `shared/kit.js`**, because it's generated. The kit serves this folder at `http://localhost:8787/template/alfrd/`. The CSP allows same-origin scripts and fetches only, so there are no CDNs and no inline scripts.

The screens call only `/api/alfrd/*` (CONTRACT §9). Until Claude B posts that the routes are live, use `mock/*.json` with the golden data from CONTRACT §5, behind a `?mock=1` query flag. In mock mode, every screen shows a **MOCK DATA** badge.

The layout is phone-first, because workers and site managers use it on site.

## Screens (one page, four views via `#clock`, `#manager`, `#payrun`, `#payslip`)

| View       | Who          | Answers                                                                              | Must show                                                                                                                                                                                                                                                                                                                                             |
| ---------- | ------------ | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `#clock`   | Worker       | "Log today's hours"                                                                  | Worker picker (labelled MOCK LOGIN), site, task, time in and out, break, then Submit. Shows the saved entry as read back from the API.                                                                                                                                                                                                                |
| `#manager` | Site manager | **"Which hours and payments need my attention today?"** (`GET /api/alfrd/attention`) | Submitted entries with Approve, or Reject with a reason. Pay runs that are `pending`, `failed` or `unknown`. A row leaves only after the API confirms.                                                                                                                                                                                                |
| `#payrun`  | Employer     | "What exactly am I about to pay, and did it land?"                                   | **Preview:** per worker, days, hours, rate, gross, CIS % and amount, net in £, plus USDC with the "DEMO SCALE £1 = 0.01 USDC" label and the shortened wallet. Also the reserve, totals and employer balance. Then **Approve and pay**, then the states below.                                                                                         |
| `#payslip` | Worker       | "Was I paid right, and can I check it?"                                              | Days, including the rejected one greyed out with its reason. Rate, gross, CIS, net and USDC. Status exactly as reported (Processing, Confirmed or Finalized). The Explorer link. **Verify on chain** shows the `verify` result. A "How to verify the hours" box has the hash, the canonical text with a copy button and the reserve transaction link. |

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
