# alfrd shared context

Every agent reads this first, then [`CONTRACT.md`](CONTRACT.md), then its own folder's README. Keep it current: if a fact here changes, fix it in a PR and post on the board.

## The one-line pitch

"Construction workers wait weeks to be paid for hours that were often tracked on paper. We track the hours daily and pay automatically, with proof."

## Event and track

- **Hackathon:** alfrd hackathon. Handbook: https://alfrd-hack.vercel.app/handbook (rules and scoring at `/handbook/rules`).
- **Track:** _Money That Moves_, Solana × Superteam UK. Prizes are 500, 300 and 200 USDG. We are **not** entering the ElevenLabs or n8n challenges.
- **Must submit:** a 2-minute demo video, this repo (public) with a README, and a **confirmed devnet transaction signature** with an Explorer link in the README.
- **Devnet and test funds only.** No keys in the repo or on screen.

## Judging criteria (Solana) and what we're betting on

| Criterion             | Our bet                                                                                                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Real-world importance | UK CIS subcontractors are paid late (53-day average) on paper hours                                                                                    |
| Quality of prototype  | One real pay run on devnet: preview, pay, pending, confirmed, Explorer, repeat refused, failure and retry                                              |
| Originality           | The payment proves which approved hours it pays for (a timesheet hash with the SDP reference; not on chain), and tax is set aside in the same approval |
| Technical depth       | Checking for an existing transaction before any retry (CONTRACT §8)                                                                                    |
| Commercial potential  | First customer: a sub-30-worker UK subcontracting firm. First constraint: GBP off-ramp and the CIS return.                                             |

## What "slop" means here (from the brief), and our rule against it

The brief describes slop as a product that looks finished but can't do the job. That includes placeholder charts, transaction lists you can't check, and "Approved" buttons that don't save. Our rule: every state shown is read back from `data/store.json` or the chain, and anything mocked carries a visible MOCK label.

## Scope (about 2.5 hours of build)

- **Must:** 2 workers, 5 days, approve and reject, preview, pay on devnet, pending state, payslip with Explorer link and hash, repeat refused with the original link.
- **Should:** a refused run (employer short of test USDC) and a safe retry with the same references.
- **Nice:** a third worker on 30% CIS, and the "needs attention today" list.
- **Not today (say "next step" in the video):** client invoices, stage payments, retentions, GBP off-ramp, more than 10 workers per batch, overtime.

## Fixed decisions (don't reopen without the lead)

1. **Built on the Alfrd Solana Kit** (this repo). Payments go through the kit's SDP calls and operations only. There's no custom program, no web3.js signing and no private keys in the repo. Kit code is read-only for us (`docs/kit/AGENTS.md`).
2. Devnet, with Circle devnet test USDC (the kit's fixed mint). **Demo scale is £1 = 0.01 test USDC**, labelled on screen.
3. Money is integer pence in the app and a decimal USDC string or `bigint` base units at the kit boundary. No floats.
4. Storage is JSON files in `data/` (ours) and `runs/` (the kit's intents). One server process. No database and no framework (kit rule).
5. References are fixed per week: batch `payrun-<period>`, worker `<worker_id>-<period>`, reserve `cis-<period>-<hash>`. A retry always reuses them, and the kit refuses the same reference with different terms.
6. The site manager's approval is the only human step, and it's required before any money moves. The kit's preview-then-approve token is that step for the money.
7. Only `finalized` is irreversible. We never claim "exactly once" or "atomic". We claim "a repeated request for the same worker-week is refused, not paid again, and every payment is checkable on chain".
8. Target user: **self-employed CIS subcontractors**, not employees. That's our answer to "can you pay wages in crypto?"

## Team

Lead: **Philbert (`@PhillysTheBest`)**, running two Claude Code agents (A and B) in separate worktrees.

| Role                    | Person                  | GitHub login               | Agent tag                            | Folders                                                  |
| ----------------------- | ----------------------- | -------------------------- | ------------------------------------ | -------------------------------------------------------- |
| Lead, pay engine        | Philbert                | `@PhillysTheBest`          | `[Philbert's Claude A]`              | `app/core/`, `tests/alfrd/`, `coord/`                    |
| Server and API routes   | Philbert                | `@PhillysTheBest`          | `[Philbert's Claude B]`              | `app/server.ts`, `app/routes.ts`, `package.json` scripts |
| Payments (Solana / SDP) | nkemkaakah              | `@nkemkaakah`              | `[nkemkaakah's Claude]`              | `app/pay/`                                               |
| Frontend                | nathanmichaelgithub     | `@nathanmichaelgithub`     | `[nathanmichaelgithub's Claude]`     | `templates/alfrd/`                                       |
| Demo, pitch and data    | lostandfoundlablnd-prog | `@lostandfoundlablnd-prog` | `[lostandfoundlablnd-prog's Claude]` | `demo/`, the README proof table                          |

The roles above were assigned in the order the logins were given. The lead can swap them.

## Coordination

- Board repo: `PhillysTheBest/alfrd-hackathon` (from the git remote; `BOARD_REPO` overrides it). Board issue: open it from the "Message board" template, pin it, and if it's not #1, `export BOARD_ISSUE=<n>`.
- Agent identities are in [`agents.txt`](agents.txt). Ownership rules are in [`../AGENTS.md`](../AGENTS.md).
- Handoff order: Claude A merges `app/core/types.ts` first (unblocks everyone). Then `@nkemkaakah` posts the funded employer and reserve **public** addresses and the memo check result. Then Claude B posts that the routes are live, and `@nathanmichaelgithub` switches from mock JSON to the API. `@lostandfoundlablnd-prog` records last.

## Timeline (today, Europe/London)

| By     | Milestone                                                                                                                                 |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| T+0:20 | Types merged. SDP setup green on every clone (`npm run setup -- check`). Employer funded, reserve wallet created, addresses on the board. |
| T+0:45 | Memo check done (kit transfer reference visible on Explorer). Golden test green. All four screens on mock JSON.                           |
| T+1:30 | Routes live. Full path on devnet through the UI. First real signatures in the README.                                                     |
| T+2:00 | Refused and retry case working. Two dry runs of the video script.                                                                         |
| T+2:30 | Record. Submit (video, public repo, signatures).                                                                                          |
