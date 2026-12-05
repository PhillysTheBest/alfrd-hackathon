---
name: alfrd-agentic-payments
description: Use when helping a participant build an agentic payment flow in the Alfrd Solana Kit. Covers the pay.sh sandbox, the sample seller, what the agent may and may not do, and how it stays separate from the SDP payment code.
---

# Agentic payments in the Alfrd Solana Kit

An agent buys from a paid HTTP service inside a funded sandbox. This kit ships its own small seller, so the whole loop runs on your machine. A person approves every charge. Nothing here moves real funds.

## Two separate systems

|                   | SDP (payouts, invoices, subscriptions)               | pay.sh sandbox (agentic payments)                |
| ----------------- | ---------------------------------------------------- | ------------------------------------------------ |
| Where the code is | `src/payments/`                                      | `integrations/pay-sh/agentic.ts` and `seller.ts` |
| Network           | Solana devnet, fixed SDP origin and devnet USDC mint | Hosted Surfpool sandbox                          |
| Wallet            | An SDP custody wallet you create                     | An ephemeral sandbox wallet that `pay` creates   |
| Credentials       | `SDP_API_KEY` in `.env`, server-side only            | None. `pay` holds its own sandbox wallet.        |

Never mix them. A sandbox payment is not an SDP payment, and the sandbox wallet is not an SDP wallet. Do not use one's identifiers, keys or addresses in the other.

## How to start a session

1. Install `pay` 0.17.0 and an agent CLI that `pay` can start (`codex` or `claude`).
2. Terminal one: run `npm run seller`. It starts the sample seller behind a pay.sh sandbox gateway on 127.0.0.1:1402. `GET /v1/market-brief` costs $0.01 and returns fixed sample text.
3. Terminal two: run `npm run agentic` (or `npm run agentic claude`). It starts `pay --sandbox codex`. The sandbox gateway can take about 30 seconds to start.
4. The launchers refuse to run if `CI`, `NO_DNA` or any `PAY_*` variable is set. Unset it and try again.
5. Read each quoted charge in the `pay` session and approve or decline it yourself.

## What the seller records

The seller writes a receipt to `runs/seller-receipts.json` when a request reaches the paid route. The gateway answers unpaid requests with HTTP 402 and forwards only after it verifies payment, so a receipt means the seller saw a forwarded request. It is **unverified**: it is not checked on-chain. Each run puts a random secret in the upstream path, so a request that skips the gateway is refused and not recorded. Someone who can read this run's temporary spec file could still forge one.

## If a purchase is refused for balance

If `pay` says the wallet "does not have enough balance" although the sandbox funded it, the balance lookup on pay.sh's side timed out (HTTP 504). Wait and try again; do not top up. The sandbox funds its own wallet with test money.

## Rules for the agent

- Never implement x402 in this package. Use the official `pay` CLI.
- Every charge needs an interactive operator approval. Do not try to bypass, pre-approve or automate the approval.
- Do not run `pay` outside the sandbox, and do not top up with real funds.
- Keep keys and wallet material out of prompts, logs, client bundles and Git.
- Do not read `.env`. To check the SDP configuration, run `npm run setup -- check`.
- If a charge's outcome is unknown, check before doing anything else. Never create a replacement purchase while an outcome is unknown.
- Provider status, on-chain success and payment attribution are different guarantees. Report which one you have.

## Evidence

The agentic example page lists the seller's receipts and also accepts imported evidence. Both are stored as **unverified** with sandbox provenance, because nothing in this package can prove a sandbox transcript is real. Say so when you present it.

An agent that wants to show a public devnet transaction needs an SDP flow as well, and the participant should confirm the requirement with the judges.

## What the agent can add

- A spending policy written down for the operator to read, such as a per-session limit or an allowed list of services. These are examples, not enforced by this package.
- A short write-up of what was bought, why, and what the operator approved.
- A tested wrapper around anything that is not the payment itself.

## What not to claim

- SDP transfers, payouts and standing orders were run live on devnet. The seller refusing unpaid requests with 402 was checked. A paid call through the gateway has not been run end to end, so do not call the agentic flow proven.
- The sandbox session is separate from SDP and has no real value.
- There is no exactly-once guarantee.
