@AGENTS.md

# alfrd (Claude Code notes)

alfrd pays construction (CIS) subcontractors in devnet test USDC for hours a site manager has approved. The CIS tax reserve transfer's SDP reference carries a hash of the timesheets (stored by SDP, not on chain: memo check, CONTRACT §4). Hackathon track: Money That Moves (Solana × Superteam UK). Built on the Alfrd Solana Kit.

Read first, in order: `coord/CONTEXT.md`, `coord/CONTRACT.md`, `docs/kit/AGENTS.md`, then the README in the folder you own (`app/core/`, `app/pay/`, `templates/alfrd/`, `demo/`).

- Runtime: Node 22.18+ runs `.ts` directly. No framework, database or build step.
- Kit commands: `npm run guide`, `npm run setup -- check`, `npm run inspect -- SIGNATURE`, `npm test`, `npm run typecheck`, `npm run format:check`.
- Our commands (added by Claude B): `npm run alfrd`, `npm run alfrd:seed`.
- Never open `.env`. Never run a command that moves test USDC (`--execute`, or the pay route) without the human's go-ahead in this session.
- Keep one background `tools/board wait` running and re-arm it after each wake.
