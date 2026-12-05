# Agent review

Keep notes on what your agent proposes to buy and record unverified sandbox evidence.

## Run from the kit

From the repository root, run:

```sh
npm run agents
```

The command opens http://localhost:8787/template/agentic/. It stores imported evidence on the local example server. It does not launch pay.sh or connect to SDP.

## Copy into your project

**Copy both folders.** This is an independent app, not a single-folder bundle. Preserve the sibling layout:

```text
your-project/
  agentic/
  shared/
```

Copy the entire `shared/` folder, including the generated client, approval workflow and CSS. Do not edit `shared/kit.js` by hand. Serve the two folders over same-origin HTTP; ES modules are not intended to run by opening a file directly.

## Kit calls

- `POST /api/evidence/import`
- `GET /api/imported-evidence`
- `GET /api/seller-receipts`

These routes call the example server's evidence.ts and the sample seller's receipt file. For a real purchase run `npm run seller` in one terminal and `npm run agentic` in another; both are interactive and every charge is approved by you. Seller receipts are unverified: the seller saw a forwarded request, nothing was checked on-chain. The pay.sh hosted Surfpool sandbox is separate from SDP devnet. The page does not need SDP readiness, launch the CLI or approve actual x402 charges.

The browser uses `../shared/kit.js`, a verbatim copy of the example client. Credentials and signing remain server-side. No new routes are required.

## Spend caps

Every sandbox charge still needs interactive operator approval. If your product also tracks a budget for the agent, enforce it on your server before anything is signed:

1. **Reserve** the price against the cap in one atomic step; refuse if it would exceed the cap.
2. **Commit** the reservation when the payment is confirmed settled.
3. **Release** it only when the payment definitely did not settle.

A payment with an unknown outcome stays reserved, so retries cannot exceed the cap. The cap is an application control: it limits what your server signs, not what the wallet key can do elsewhere.

## Make it yours

Adapt the track HTML, CSS and `agentic.js`; put business policy, payment validation, signing and idempotency on your server using the existing kit.

Mark a proposed purchase as reviewed or decline it, then import separately observed sandbox evidence. Every entry remains Unverified.

Provider status is distinct from on-chain success and payment attribution.
