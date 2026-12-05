# Invoice studio

Issue a private invoice or manage an outgoing schedule.

## Run from the kit

From the repository root, run:

```sh
npm run payments
```

The command opens http://localhost:8787/template/invoices/. It is live: it sends from your SDP sandbox wallet with test USDC. Follow the SDP setup page first (`npm run guide`, then `/sdp/`) to create the wallet and fund it with test USDC from faucet.circle.com and a little SOL from faucet.solana.com, then run `npm run setup -- check` until the last line starts with `Next: Ready`.

## Copy into your project

**Copy both folders.** This is an independent app, not a single-folder bundle. Preserve the sibling layout:

```text
your-project/
  invoices/
  shared/
```

Copy the entire `shared/` folder, including the generated client, approval workflow and CSS. Do not edit `shared/kit.js` by hand. Serve the two folders over same-origin HTTP; ES modules are not intended to run by opening a file directly.

## Kit calls

- `GET /api/readiness`
- `POST /api/invoices/preview`
- `POST /api/subscriptions/preview`
- `POST /api/subscription-actions/preview`
- `POST /api/ops/execute`
- `GET /api/invoices/REF`
- `GET /api/subscriptions/REF`

The handler delegates to operations.ts, which uses createInvoice and invoiceStatus in src/payments/invoices.ts and the prepare, create, activate, collect, cancel and get functions in src/payments/subscriptions.ts. Recurring payments are outgoing schedules from a managed wallet, not charges on external payers.

The browser uses `../shared/kit.js`, a verbatim copy of the example client. Credentials and signing remain server-side. No new routes are required.

## Make it yours

Adapt the track HTML, CSS and `invoices.js`; put business policy, payment validation, signing and idempotency on your server using the existing kit.

Copy the private payer link when it first appears. If a collection response is lost, reconcile the original reference rather than collecting again.

Provider status is distinct from on-chain success and payment attribution.
