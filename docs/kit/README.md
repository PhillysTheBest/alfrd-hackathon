# Alfrd Solana Kit

**Build the future of stablecoins.** A TypeScript starter for Alfrd's Payments & Money Movement track. It sends test USDC on Solana devnet and keeps the risky parts safe. You decide what to build.

## Students: open the hackathon guide first

**`npm run guide` is the front door to the hackathon.** Clone the repository, then run:

```sh
git clone https://github.com/trilltino/alfrd-solana-kit.git
cd alfrd-solana-kit
npm ci
npm run guide
```

You need Node.js 22.18 or newer (`node --version`).

Keep that terminal open while you read the guide. When you are ready to build, press `Ctrl+C` to stop the guide server, then run exactly one track command:

```sh
npm run payouts
npm run payments
npm run agents
```

Use the full `npm run ...` command shown above. Each command opens that track's starter. The guide takes you through this path first:

1. **Landing page:** the event, the three track starters and the schedule.
2. **`/sdp/`:** set up devnet, create a wallet, fund it with test USDC and a little SOL, and use it in your example.
   Agentic teams use **`/pay-sh/`** instead; it covers the separate pay.sh sandbox.
3. **`/guide/build/`:** copy starter, frontend and track prompts into your coding assistant so it reads the repo, explains the kit and builds with you.
4. **Standalone starters:** [`/template/payouts/`](http://localhost:8787/template/payouts/), [`/template/invoices/`](http://localhost:8787/template/invoices/) and [`/template/agentic/`](http://localhost:8787/template/agentic/). Each runs live, so finish setup first. Copy the selected app **and the sibling `templates/shared/` folder** together; see [the template guide](templates/README.md).
5. **`/guide/quickstart/`:** QuickStart: compare the three tracks, then preview, send and verify one test-USDC payment.
6. **`/guide/submissions/`:** what to hand in and how the judges score it.

Before you build, copy `.env.example` to `.env` and fill in the three settings it explains: your SDP API key, a project name and your wallet's custody ID. The `/sdp/` page walks through each one. Agentic teams do not need them.

Your wallet needs test USDC from [faucet.circle.com](https://faucet.circle.com) and a little devnet SOL from [faucet.solana.com](https://faucet.solana.com). Standing orders fail without the SOL.

Check it worked:

```sh
npm run setup -- check
```

You are ready when the last line starts with `Next: Ready`. Until then it names the next thing to fix.

## Send your first payment

Use the address of a second devnet wallet as `ADDRESS`. The first command only previews. Add `--execute` to send.

```sh
npm run quickstart -- demo-001 ADDRESS 0.10
npm run quickstart -- demo-001 ADDRESS 0.10 --execute
```

Paste the returned signature into `npm run inspect -- SIGNATURE`, or open its explorer link. If the result is unclear, check before sending again. Never send a replacement payment while an outcome is unknown.

## Pick a track

| Track                 | Run                | Start with                                 |
| --------------------- | ------------------ | ------------------------------------------ |
| Payouts               | `npm run payouts`  | Pay several people in one batch            |
| Programmable payments | `npm run payments` | Invoices and recurring payments            |
| Agentic payments      | `npm run agents`   | An agent buys inside a sandbox with pay.sh |

After using `npm run guide`, stop its server with `Ctrl+C` and run one command from the table. Each command starts the same local server and opens that track's small starter. Payouts and invoices send from your SDP wallet, so finish the SDP setup first. The agent starter reviews proposed purchases and records evidence; actual sandbox purchases still use `npm run agentic` in an interactive terminal. Every operational command is listed at the bottom of this page.

Words used here: a subscription, a standing order and a recurring payment are the same thing. `npm run agents` opens the agent starter page; `npm run agentic` starts the live sandbox session in your terminal.

## Where things are

| Path                   | What it is                                                 |
| ---------------------- | ---------------------------------------------------------- |
| `src/payments/`        | The SDP calls. Import these into your own server.          |
| `src/solana/`          | Read-only transaction inspection.                          |
| `tools/cli/`           | The command-line scripts.                                  |
| `integrations/pay-sh/` | The pay.sh launcher. Agents read `SKILL.md` there.         |
| `examples/alfrd-kit/`  | The local web demo, with a policy file for your own rules. |
| `templates/`           | Three track apps; copy an app and its shared sibling.      |

## Ideas to build

- **Best first pick: creator royalty splitter (payouts).** One sale is divided among writers, producers and a label by percentage, previewed, approved and paid as one batch. The batch payout path is the one confirmed live on devnet, so this has the best chance of a working end-to-end demo. Show the failed-recipient retry as your unhappy path.
- **Group bill (invoices).** One bill is split into several private pay links, and the page shows who has paid, who has not and what has expired.
- **Creator subscription (recurring payments).** Fans start a monthly standing order, the creator sees active and cancelled plans, and every demo order is cancelled afterwards.
- **Research agent that buys data (agentic payments).** The agent buys the sample market brief from `npm run seller`, and you approve each charge. The page shows what was bought and why, with seller receipts labelled unverified.
- **Payout failure console (any track).** One screen that groups payments as processing, confirmed, finalized and failed, and says which guarantee you actually have for each.

More starter ideas are in the guide at `/guide/build/`, or ask your assistant with the prompts below.

## FAQ: starter prompts

Paste any of these into your coding assistant from the repository root. Replace the bracketed parts. The guide at `/guide/build/` has more, each with a copy button.

### What is in this kit, and what do I build?

```text
Read AGENTS.md and README.md, then look through src/payments/, src/solana/, templates/, tools/cli/ and integrations/pay-sh/.

Explain in plain language what this kit gives me, what my team builds ourselves and how the pieces fit together. Finish with a short map: which folder to open first for payouts, for programmable payments and for agentic payments.

Do not change anything yet.
```

### What can I build for my track?

```text
I am working on the [payouts / programmable payments / agentic payments] track at a five-and-a-half-hour hackathon.

Read AGENTS.md and the matching starter in templates/. Suggest five product ideas my team could build in the time using what this kit already provides.

For each idea give me: the customer, the payment problem, what the kit supplies, what my team adds and a demo we could show on devnet. Then recommend the one with the best chance of a working end-to-end demo.
```

### How does SDP fit into my product?

```text
My product idea: [for example: a creator royalty distributor]
Read src/payments/client.ts, src/payments/wallets.ts and the module for my track in src/payments/.
Explain how the Solana Developer Platform fits into my product: what SDP holds (wallets and recipients), what it executes (transfers, batches, invoices and recurring payments), what stays on my own server and what my product decides. Explain the difference between the custody ID and the provider wallet ID.
Trace one payment from my screen to SDP and back, naming the file at each step and the status my screen should show at each step.
```

### How does pay.sh work?

```text
My product idea: [for example: a research agent that buys paid market data]
Read integrations/pay-sh/agentic.ts, integrations/pay-sh/SKILL.md and templates/agentic/.
Explain how pay.sh works in this kit: what happens from the agent request, to the 402 response with payment requirements, to the payment, to the delivered resource. Say who approves each charge and where, why the sandbox wallet is separate from SDP, what the kit launches and what my team builds.
Finish with how my idea would use this flow and which spending policy it needs.
```

### Is my setup working?

```text
Run npm run setup -- check and explain the result in plain language.
Tell me the next thing to fix, one step at a time, and how to fix it. Use only the command output; the .env file stays closed. Wait for me to confirm each step before moving to the next.
```

### I am stuck. What is blocking me?

```text
I am stuck here: [paste the error message or describe the step that fails]
Read AGENTS.md and run npm run setup -- check. Explain in plain language what is blocking me, the most likely cause and the smallest next step.
Consider the usual causes: a wallet with no devnet SOL or USDC, the provider wallet ID used in place of the custody ID, a server that needs a restart after a .env change, and a payment whose outcome is still unknown. Show me how to confirm the cause before changing anything.
```

## Submission

To submit, bring:

- A working devnet demo.
- A public transaction signature.
- A repository with a README another person can follow.
- A credible financial use case.
- Optional but helpful: a Loom or YouTube walkthrough, or a document explaining the product.

The judges score real-world importance, prototype quality, originality, technical and research depth, and commercial or deployment potential. See `/guide/quickstart/#submission` for what to show. The frontend templates are provided and are expected to be intuitive and relevant to the product you choose to build, so adapt them rather than submitting them unchanged. Running the starter earns no points on its own.

Building with an AI assistant? Give it [AGENTS.md](AGENTS.md). The repository's `.mcp.json`, `.cursor/mcp.json` and `.codex/config.toml` connect assistants to the public Solana documentation server at `mcp.solana.com`, so questions you ask there go to that service. Delete those files if you do not want that.

Operational commands preview first and only change state or move test USDC with `--execute`. Setup steps and API-key permissions are on the SDP page opened through `npm run guide`.

### Setup

- `npm run setup -- check` lists your wallets and balances and says what to do next.
- `npm run setup -- wallet PROVIDER REFERENCE` creates a wallet, such as `privy`. Use it for your first wallet or for another. It needs the Wallets **Manage** permission, and you must then add the new wallet to your key under **Access**.
- `npm run setup -- recipient REFERENCE ADDRESS` registers a beneficiary.

### First payment and inspection

```sh
npm run quickstart -- demo-001 ADDRESS 0.10
npm run quickstart -- demo-001 ADDRESS 0.10 --execute
npm run inspect -- SIGNATURE
npm run inspect -- SIGNATURE ADDRESS 0.10
npm run inspect -- SIGNATURE ADDRESS 0.10 REFERENCE
```

With an address and amount, `inspect` also checks the recipient's net credit and that an SPL Token transfer of exactly that amount went into one of their token accounts. The optional reference must appear in the transaction. The output has `matchesExpected` and a `rejections` list; each entry has a code (`wrong_recipient`, `wrong_mint`, `wrong_amount`, `wrong_reference`, `not_token_transfer` or `tx_failed`) and a reason. A match is chain evidence only, not proof of who paid. A missing finalised RPC result is not evidence that a payment failed.

### Payouts

1. Register each recipient: `npm run setup -- recipient contact-001 ADDRESS --execute`.
2. Copy the returned IDs and address into a local JSON file shaped like `tools/cli/payout.example.json`.
3. Choose a unique business run reference.
4. `npm run payouts:cli -- run payout.local.json` estimates the batch. Append `--execute` after review.
5. `npm run payouts:cli -- status BATCH_ID` shows each recipient's result.

A batch may settle in several transactions, and each failed recipient shows its reason. A run reference never pays twice, so retry failed recipients from the dashboard.

### Invoices

- `npm run invoice -- create inv-001 0.10 EXPIRY` previews a request. Replace `EXPIRY` with a future time such as `2027-01-31T18:00:00Z`.
- Append `--execute` to create it, then send the hosted link to the payer privately. Do not publish link tokens.
- `npm run invoice -- status REQUEST_ID` checks provider status and any chain evidence.

The payer needs their own devnet wallet with test USDC. Record invoice IDs in your application.

### Subscriptions

These are outgoing schedules from a managed wallet, not charges against external wallets. The wallet needs a little devnet SOL as well as USDC, or activation fails. Copy `tools/cli/subscription.example.json` to `subscription.local.json` and fill in a registered recipient.

```sh
npm run subscription -- create subscription.local.json --execute
npm run subscription -- status ID
npm run subscription -- activate ID UPDATED_AT activation-001 --execute
npm run subscription -- collect ID UPDATED_AT collection-001 --execute
npm run subscription -- cancel ID cancellation-001 --execute
```

- `create` stores a schedule and does not pay. `status` shows its terms and `updatedAt`.
- The first collection is due on activation by default. Check whether it was already collected before trying `collect`, which only requests a due collection.
- Cancelling also works before activation. `status` then shows `tokenApproval`. Check it ends up `revoked`, or `kept` only because another schedule still uses it. A paused schedule shows `pausedReason`.

### Agentic payments

Install the official [pay CLI](https://pay.sh/docs/toolchain/install), then start a session from a real terminal:

```sh
pay --version
npm run seller      # terminal one: sample paid endpoint, $0.01 per request
npm run agentic     # terminal two: agent session; you approve each charge
```

The seller's gateway answers unpaid requests with HTTP 402 and records a receipt when a request is forwarded. Receipts are unverified (not checked on-chain). Unpaid refusal was checked; a paid call end to end has not been confirmed. Needs the `codex` or `claude` CLI installed. If `pay` says the wallet "does not have enough balance" although the sandbox funded it, the balance lookup on pay.sh's side timed out (HTTP 504). Wait and try again; do not top up. The sandbox funds its own wallet with test money.

The launcher only runs with `pay 0.17.0`, the version its arguments were checked against, and stops on any other. It starts the funded sandbox with `codex` (or `claude`: `npm run agentic claude`) and refuses CI, non-interactive terminals, `NO_DNA` and inherited `PAY_*` variables. pay.sh owns a separate ephemeral wallet and shows each payment for approval. Check the service, recipient, amount and network before you approve, and stop if a quote is unclear or changes.

The launcher keeps the terminal rather than piping `pay` into the web demo, because pay 0.17.0 has no stable quote-binding interface. A browser preview must never suggest it approves a later charge, because that charge could have a different price or payee.

### Retrying safely

- Repeat an operation with the same reference and the same inputs. Never choose a new reference while the outcome is unknown.
- SDP keeps idempotency keys for 24 hours. Transfers, payout batches and subscriptions still recognise their reference after that. Invoices and recipient registrations do not, so repeating `invoice create` a day later makes a second invoice.
- A new or rotated API key does not inherit this protection. Check the original record before repeating anything sent with the old key.

## Licence

[MIT](LICENSE).
