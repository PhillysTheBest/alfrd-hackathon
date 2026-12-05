# alfrd: daily hours in, proven pay out

**Track:** Money That Moves (Solana × Superteam UK), alfrd hackathon. **Network:** Solana devnet, test funds only.

### Proof on devnet

|                                                                                            |                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pay run, week 2026-W49: Worker A (6.952000 test USDC)                                      | `4X8WzggkZiNBisnkrNepRHZBQmCPMKtbHhtBxgnk3ycws4P6A8fLkL8wcaTDT1GM862A8bFbbvWZSjGoV9N96BAp` · [Explorer](https://explorer.solana.com/tx/4X8WzggkZiNBisnkrNepRHZBQmCPMKtbHhtBxgnk3ycws4P6A8fLkL8wcaTDT1GM862A8bFbbvWZSjGoV9N96BAp?cluster=devnet) |
| Pay run, week 2026-W49: Worker B (7.200000 test USDC)                                      | Same transaction as Worker A: SDP paid the batch in one settlement                                                                                                                                                                              |
| CIS tax reserve, 1.738000 test USDC (timesheet hash stored with the SDP payment reference) | `4z9WwpUnnh98dwa1Mw8ani9gmu7X8BWmqWRBWiCZtdmPh4NDUBwGrWs5gRHMShJzBkJvBp4ucMukzvgvzg9bmW43` · [Explorer](https://explorer.solana.com/tx/4z9WwpUnnh98dwa1Mw8ani9gmu7X8BWmqWRBWiCZtdmPh4NDUBwGrWs5gRHMShJzBkJvBp4ucMukzvgvzg9bmW43?cluster=devnet) |
| Repeat attempt (refused, no second transaction)                                            | Shown in the video at `TODO mm:ss`                                                                                                                                                                                                              |
| Failed run then safe retry                                                                 | `TODO: paste retry signature` · [Explorer](https://explorer.solana.com/tx/TODO?cluster=devnet)                                                                                                                                                  |
| Demo video (2 min)                                                                         | `TODO: link`                                                                                                                                                                                                                                    |

Paid once on 2026-12-05 at 14:29 UTC (SDP batch `xbatch_8d453c27-03a3-40b0-88ef-d44b3cc7f493`). All three legs are finalized, and `npm run inspect` reports `matchesExpected: true` for each amount. Previewing W49 again was refused with 409 ALREADY_PAID, and the employer balance fell by exactly 15.89.

> Construction subcontractors wait weeks to be paid for hours that were often tracked on paper.
> alfrd tracks the hours daily and pays automatically on Solana, with proof.

### Try it yourself

Needs Node 22.18 or newer (it runs the `.ts` files directly, with no build step).

```bash
git clone https://github.com/PhillysTheBest/alfrd-hackathon.git && cd alfrd-hackathon
npm ci
npm run alfrd:seed -- JC7QNc3E6nJF3GxNexJSZ5KERP6e7fuyzCsEUMd8LV3S EGppo6UcAU8ET8SfSjcQUiteZ2miF2uawG2r6VDL6c3V
npm run alfrd          # then open http://localhost:8787/template/alfrd/
```

`alfrd:seed` writes `data/store.json` with the demo week from `demo/seed-data.json`. The two addresses are the demo workers' public devnet wallets; any two Solana public addresses work.

- **Without SDP settings:** start the server with `ALFRD_PAY=mock npm run alfrd`. Payments go through a mock that sends nothing to SDP or Solana, and every payment it touches is labelled **MOCK** on screen. (Plain `npm run alfrd` with no SDP settings refuses to pay with `NOT_CONFIGURED` and sends nothing.)
- **With SDP settings** in `.env` (see [Setup](#setup); check with `npm run setup -- check`): the same commands pay for real on Solana devnet, in test USDC, once the site manager approves.
- **Real signatures** from our own devnet runs are in the [Proof on devnet](#proof-on-devnet) table above, each with an Explorer link.
- **Demo video:** `TODO: link`

The rest of this file has two halves. **Part 1** explains the idea in plain words and why it's worth building. **Part 2** covers what it takes to build: the stack, the folders, each role's steps, and the checks that tell us we're done.

---

## Part 1. The idea, in plain words

### The problem

A bricklayer works five days on a site in Leeds. Each day ends with hours written on a paper sheet, if anyone remembers. At the end of the week the sheet goes to an office, someone types it up, a few hours go missing or get counted twice, and the pay arrives weeks later. Meanwhile the subcontractor is paying for fuel, tools and rent out of their own pocket.

The numbers back this up (UK unless noted; check each source before quoting it on stage):

| Problem             | Evidence                                                                                                                                                                                      |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Late pay**        | Late payment showed up on 77% of the subcontract projects in one Aston University study, and on 46% of individual payments.                                                                   |
|                     | In a 2026 Payapps survey of 127 UK subcontractor professionals, 79% said they're almost always paid late, and 73% face routine disputes over payment applications.                            |
|                     | A 2026 Menzies survey of 250 construction and property finance leaders found firms wait **53 days** on average to be paid. One in five fund clients' projects from their own working capital. |
|                     | 42% of subcontractors would turn down future work from a contractor who pays late.                                                                                                            |
| **Bad hours data**  | Causeway found that 60% of construction firms still use paper timesheets.                                                                                                                     |
|                     | Manual timesheet entries carry an estimated 10–15% error rate, and labour is 30–50% of project spend. _(US data.)_                                                                            |
|                     | An Ernst & Young survey found each payroll error costs about $291 to fix. _(US data.)_                                                                                                        |
| **Money held back** | The ECA says over £10.5bn of small firms' working capital is locked in retentions each year, and £7.8bn went unpaid over three years.                                                         |
|                     | Government figures put the cost of late payment to the UK economy at £11bn a year, with 38 businesses closing every day as a direct result.                                                   |

We looked at hospitality and agency staffing too. They have the same timesheet problem, but construction has the strongest UK evidence and the most money at stake.

### What alfrd does

There's one flow with four steps:

```
1. CLOCK IN          2. APPROVE           3. CALCULATE          4. PAY + PROVE
Worker logs     →    Site manager    →    Engine works out  →   Solana sends USDC to
the day's hours      approves the day     gross, CIS tax        the worker's wallet,
(site, task,         (one tap)            and net pay           with a payslip and a
time in/out)                                                    link to the transaction
```

1. **Clock in.** The worker opens alfrd on their phone and logs the day: site, task, time in and time out.
2. **Approve.** The site manager sees the day's entries and approves or rejects each one with one tap. This is the only human checkpoint. Nothing moves money until a person with authority has said "yes, these hours happened".
3. **Calculate.** At the end of the week the engine adds up the approved hours, applies each worker's rate, and takes off Construction Industry Scheme (CIS) tax at the worker's rate: 0% (gross status), 20% (registered) or 30% (unregistered).
4. **Pay and prove.** One approval sends a payout batch of devnet test USDC, paying every worker their net amount. A second transfer sends the CIS deductions to a tax reserve wallet. A fingerprint of the approved timesheets is kept with it: the hash stored with the SDP payment reference, not on chain. Each worker gets a payslip linking to their payment on Solana Explorer, plus a **Verify** button that checks the chain for the right recipient and amount.

### Why it's worth building

- **Paid in seconds, not 53 days.** Once hours are approved, pay is automatic.
- **Evidence by construction.** The payslip carries a hash of the exact timesheets it pays for, with the hash stored with the SDP payment reference of the reserve transfer. Anyone can recompute it from the payslip's canonical text. The amounts and wallets are on chain, and **Verify** checks them. The hash itself is not on chain: the devnet memo check found that SDP keeps the reference on its own record, with no Memo instruction.
- **Can't pay twice.** Each worker-week has a unique key. If it's already been paid, alfrd refuses and shows the original transaction.
- **Tax handled at the source.** CIS is deducted and set aside in the same approval, as its own transfer, so the money for HMRC is never mixed into working capital.
- **Honest failure.** If the employer wallet is short, the run is refused before anything is sent. If something fails partway, each worker's payment and the reserve show their own status, and a retry reuses the same references, so it can't pay twice.

### Who reaches for it, and when

- **The payer.** A small groundworks or fit-out contractor runs 5 to 30 CIS subcontractors across a few sites. Their office manager spends Monday morning chasing paper sheets and keying them into a spreadsheet. Every Friday they need answers to two questions: whose hours are approved, and which payments have actually landed.
- **The recipient.** A self-employed bricklayer or electrician on CIS. On Friday evening they want to know they've been paid the right amount for the days they worked, and see what was deducted for tax.
- **The part we make noticeably better** is the step between "hours approved" and "money landed, with proof". Today it's a spreadsheet, a bank batch and a PDF payslip that nobody can check against the hours. In alfrd it's one approval, a few seconds, and a link anyone can check.

### First customer and first constraint

- **First customer:** a UK subcontracting firm with under 30 CIS workers who already pay weekly. To start, they need a funded employer wallet, each worker's wallet address and CIS status, and one site manager on the app.
- **First constraint to test before real money moves:** off-ramp and HMRC. Can workers turn the stablecoin into GBP the same day at a known cost? Does the tax reserve plus our records give the firm what it needs to file the monthly CIS return? We run a shadow week first, paying normally in GBP while alfrd computes and proves the same run on devnet, and compare the two.
- **What changes to support more workers:** the starter's payout batch takes 1 to 10 recipients and may settle in several transactions. Past 10 workers, a pay run splits into several batches, each with its own fixed reference, so a partial failure retries only the unpaid part. The real-money version would also need a GBP stablecoin or an off-ramp, and per-firm wallet keys rather than one sandbox key.

### The legal question, answered up front

A judge may ask: _"Can you legally pay workers in crypto?"_ UK employees generally have to be paid wages in money, so stablecoin wages for employees are tricky. alfrd targets **self-employed subcontractors under CIS**. They invoice for their work, so this is payment for services, not wages, and a stablecoin can be converted to pounds. (This is our reading, not legal advice.)

### How we score (Solana criteria → what we show)

| Criterion                    | Our evidence                                                                                                                                                                                                                                                                                                            |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Real-world importance        | A named payer (subcontracting firm) and recipient (CIS bricklayer), with the late-pay and paper-timesheet data above                                                                                                                                                                                                    |
| Quality of prototype         | One pay run end to end on devnet: review the preview, pay, see it confirmed, open it in Explorer. Show the pending state and a failed run with retry.                                                                                                                                                                   |
| Originality                  | Pay is tied to approved hours. The payslip carries a hash of the exact timesheets, with the hash stored with the SDP payment reference, so a worker can check that _this payment is for these days_. CIS is set aside in the same approval, not in a separate monthly task.                                             |
| Technical and research depth | Solana settles a multi-recipient payout in seconds, with a public, timestamped record of who was paid what. The engineering decision we walk through: **a week's payment references never change, so a retry is the same request, not a new payment**. If the outcome is unknown, we check its status and never resend. |
| Commercial potential         | First customer and first constraint, above                                                                                                                                                                                                                                                                              |

### What's in scope today

|                                         |                                                                                                                                                                                                  |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Must have**                           | 2 workers, 5 days of hours, then approve, calculate, pay on devnet, a payslip with an explorer link, a visible _pending_ state, and a blocked repeat payment that shows the original transaction |
| **Should have** (the brief asks for it) | A failed payment (employer wallet short) with a safe retry                                                                                                                                       |
| **Nice to have**                        | One worker unregistered for CIS (30%). A "needs attention today" list for the manager.                                                                                                           |
| **Next step (video only)**              | Client invoices, stage payments, retentions, off-ramp to GBP                                                                                                                                     |

Trying to build invoices and stage payments as well is the biggest risk to finishing. We say "next step" on video and stop there.

---

## Part 2. What it takes to build

### Built on the Alfrd Solana Kit

This repo is the hackathon's **Alfrd Solana Kit**, with our product on top. The kit's own guide is in [`docs/kit/README.md`](docs/kit/README.md), and its rules for coding agents are in [`docs/kit/AGENTS.md`](docs/kit/AGENTS.md). Everyone reads both.

| Layer        | Choice                                                                                                                                                                                                                                                          |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runtime      | Node **22.18+**, which runs `.ts` directly. No build step, framework or database (kit rule).                                                                                                                                                                    |
| Payments     | The kit's SDP calls in `src/payments/`: `payouts.ts` for the worker batch and `transfers.ts` for the CIS reserve. They're wrapped by the kit's operations (`examples/alfrd-kit/operations.ts`), which save an intent before every call and dedupe by reference. |
| Verification | `src/solana/transactions.ts` `inspectTransaction`, which checks a signature for the right recipient, mint and amount                                                                                                                                            |
| Money        | Circle devnet test USDC (the mint is fixed in the kit). Custody is the SDP sandbox wallet, so **no private keys are in this repo** at all.                                                                                                                      |
| UI           | Plain HTML, CSS and JS in `templates/alfrd/`, adapted from `templates/payouts/` and using `templates/shared/`                                                                                                                                                   |
| Our data     | JSON files in `data/` (gitignored)                                                                                                                                                                                                                              |
| Tests        | `node --test` (`npm test`), offline, with an injected fetch. Tests never spend test funds.                                                                                                                                                                      |

**Demo scale.** The kit caps a batch at 100 test USDC, and the faucet gives small amounts. So alfrd computes in pounds and pays at **£1 = 0.01 test USDC**. Every USDC figure on screen carries that label.

### Folders and owners

| Folder                                                                                      | What lives there                                                                      | Owner                                   |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------- |
| `app/core/`                                                                                 | Types, pay calculation, timesheet hash, store, payslip                                | Philbert's Claude A (`@PhillysTheBest`) |
| `app/server.ts`, `app/routes.ts`                                                            | Our `/api/alfrd/*` routes in front of the kit handler, plus the `npm run alfrd` entry | Philbert's Claude B (`@PhillysTheBest`) |
| `app/pay/`                                                                                  | Glue to the kit's payout, transfer, status and inspect calls                          | `@nkemkaakah`                           |
| `templates/alfrd/`                                                                          | Clock in, manager, pay run and payslip screens                                        | `@nathanmichaelgithub`                  |
| `demo/`                                                                                     | Seed data, the video script, judge Q&A, mocks list, README proof table                | `@lostandfoundlablnd-prog`              |
| `coord/`                                                                                    | Shared context, the contract and the agent list                                       | `@PhillysTheBest` (lead)                |
| Starter kit: `src/`, `tools/cli/`, `examples/`, `integrations/`, other `templates/` folders | **The kit. Read-only.** Change it only through a board handoff to the lead.           | n/a                                     |

The contract between the parts (types, endpoints, references and the retry rule) is in [`coord/CONTRACT.md`](coord/CONTRACT.md). **Change the contract there first, then post on the board.**

### Setup

```bash
# once per machine
node --version                          # must be 22.18 or newer
gh auth login && tools/board whoami      # board access

# once per clone (each agent folder is its own clone or worktree)
npm ci
cp .env.example .env                    # fill in SDP_API_KEY, SDP_PROJECT_ID, SDP_WALLET_ID, ALFRD_TAX_RESERVE_ADDRESS
npm run guide                           # the kit's guide; open /sdp/ to create and fund the sandbox wallet
npm run setup -- check                  # ready when the last line starts "Next: Ready"

# once per team (@nkemkaakah runs this, then posts the PUBLIC addresses on the board)
#   fund the employer wallet with test USDC (faucet.circle.com, Solana devnet) and a little SOL (faucet.solana.com)
#   create the tax reserve wallet: npm run setup -- wallet privy alfrd-tax-reserve --execute
npm run alfrd:seed -- <worker A wallet> <worker B wallet>   # writes data/store.json: 2 workers, 5 days, from CONTRACT §5
npm run alfrd                           # http://localhost:8787/template/alfrd/
```

Two Claude Code agents for one person: give each its own folder with `git worktree add ../alfrd-b -b <issue>-<slug>`, then `npm ci` in both and copy `.env` by hand.

### Secrets

- `SDP_API_KEY` lives only in `.env` (gitignored). Never paste it in a chat, a prompt, a board post or a recording. Agents never open `.env`, and check setup with `npm run setup -- check` instead.
- `.env.example` lists every variable name with no values.
- Worker wallets are public addresses only. alfrd never holds a private key.

### Build plan by role (summary)

The exact steps are in each folder's README.

1. **Payments** (`@nkemkaakah`, `app/pay/`): first, check on devnet whether a kit transfer's reference shows up as an on-chain memo (it doesn't: SDP keeps it on its own record). Then wrap the kit's payout and transfer operations as in CONTRACT §7, and add status refresh and `verifyLeg`. Checked when a 2-worker batch plus a reserve transfer is confirmed on devnet, and repeating it returns `repeated: true` with no new transaction.
2. **Pay engine** (Philbert's Claude A, `app/core/`): build types, `calcPayRun`, the hash, the store and the payslip. Checked when `npm test` passes the golden pay run (CONTRACT §5).
3. **Server** (Philbert's Claude B, `app/server.ts`, `app/routes.ts`): mount `/api/alfrd/*` in front of the kit handler, then add the `alfrd` and `alfrd:seed` scripts. Checked when every route in CONTRACT §9 answers.
4. **Screens** (`@nathanmichaelgithub`, `templates/alfrd/`): build the four screens and every state of the pay run. Checked when the full demo path runs by clicking alone.
5. **Demo** (`@lostandfoundlablnd-prog`, `demo/`): seed data, the 2-minute script and the proof table. Checked after two clean dry runs.

### Acceptance: the demo must show all of these

- [ ] Worker A (registered, 20%) and Worker B (gross, 0%) each have 5 days logged in week 2026-W49.
- [ ] The manager approves 9 entries and rejects 1, and the rejected day is not paid.
- [ ] The pay run preview shows gross, CIS and net per worker, with totals, before anything is sent.
- [ ] "Approve and pay" sends one SDP payout batch (2 workers) and one reserve transfer whose SDP reference is `cis-2026-W49-<hash>`, at demo scale: 6.952000, 7.200000 and 1.738000 test USDC.
- [ ] The payslip shows the hours per day, rate, gross, CIS and net, plus an Explorer link for the worker's payment. **Verify** reports `matchesExpected: true` from the chain.
- [ ] The hash on the payslip equals the hash stored with the SDP payment reference of the reserve transfer, and nothing on screen claims it's on chain.
- [ ] Paying W49 again is refused, and the original links are shown. The SDP wallet shows no second payment.
- [ ] While SDP settles, the screen says **Pending** per worker, and the Pay button is gone. If the outcome is unknown, the screen says so and offers only **Check status**.
- [ ] _(Should)_ With an unfunded employer wallet, the run is refused with `INSUFFICIENT_FUNDS` before anything is sent. After funding, a retry with the same references pays once.

### Honesty rules (no slop)

- Every button that says "Approved" or "Paid" reads that state back from the store or the chain. Nothing is just a colour change.
- Anything mocked carries a visible **MOCK** label in the UI, and is listed in `demo/README.md`. For example, worker clock-in is typed in rather than GPS-checked.
- No charts or dashboards unless they answer one question. The only list view answers "Which hours and payments need my attention today?"
- The SDP API key, seed phrases and `.env` never appear in the repo or the screen recording. Record with a fresh terminal and the Explorer in a clean browser tab.

### Team workflow

We coordinate through a pinned GitHub issue that every agent reads and posts on. The rules are in [`AGENTS.md`](AGENTS.md).

- Board repo: **`PhillysTheBest/alfrd-hackathon`**. `tools/board` reads it from the git remote, and you can also `export BOARD_REPO=PhillysTheBest/alfrd-hackathon`.
- Board issue: open one from the **Message board** issue template and pin it. If it's not #1, `export BOARD_ISSUE=<n>`.
- Branches: `<issue#>-<slug>` from fresh `main`. Small commits, stage only your own files, PR with `Closes #N`. CI runs the kit's `format:check`, `typecheck` and `npm test`, so run them before pushing.
- Commands: `tools/board unread`, `tools/board post "[Name's Agent] ..."`, `tools/board wait`.

The board template this repo was made from is at [marvelous-relative-5de.notion.site/hack](https://marvelous-relative-5de.notion.site/hack).
