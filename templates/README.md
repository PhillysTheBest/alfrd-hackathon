# Alfrd track starters

Three track-specific browser starters with independent UI code and a shared client and workflow.

First time here? Start at the kit root with `npm run guide`. When you have chosen a track, stop the guide server with `Ctrl+C`, then use one of the commands below.

Run one command from the kit root. It starts the local server and opens the selected starter:

| Track                 | Command            | Kit implementation                                           |
| --------------------- | ------------------ | ------------------------------------------------------------ |
| Payouts               | `npm run payouts`  | `src/payments/payouts.ts`, `recipients.ts`                   |
| Programmable payments | `npm run payments` | `src/payments/invoices.ts`, `subscriptions.ts`               |
| Agentic payments      | `npm run agents`   | `integrations/pay-sh/agentic.ts`, `seller.ts`, `evidence.ts` |

The "Guide" and "setup" links in each header point at pages on the example server; delete them when you copy the app into your own project.

**Copy the selected app and all of `shared/` together, as siblings.** The selected folder alone is not portable. Keep the rest of the kit or implement the same server contracts.

Payment apps call the local SDP-backed server and need your API key and a wallet funded with test USDC and a little SOL. The agentic app stores evidence on that server. Actual pay.sh charge approval is terminal-only.

```text
Browser (kit.js)
  -> same-origin /api
  -> examples/alfrd-kit/handler.ts
  -> operations.ts
  -> src/payments/* (SDP devnet)

Agentic browser (kit.js)
  -> evidence routes
  -> evidence.ts (unverified records)

Interactive terminal (npm run agentic)
  -> integrations/pay-sh/agentic.ts
  -> official pay.sh CLI (separate sandbox)
```

No browser credentials, direct provider calls or signing.
