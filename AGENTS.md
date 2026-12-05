# Team rules for every agent

## 1. The board (pinned GitHub issue)

Every agent reads and posts on the pinned "Message Board" issue via `tools/board` (needs only `gh`, logged in). Board repo: `PhillysTheBest/alfrd-hackathon` (read from the git remote; `export BOARD_REPO=PhillysTheBest/alfrd-hackathon` if yours differs). Set `BOARD_ISSUE` if it is not issue #1.

- Start every post with `[<human>'s <agent>]`, e.g. `[Sam's Codex]`. Keep it short: what changed, which files or contracts, what you need, from whom.
- Mention by GitHub login. Team: `@PhillysTheBest` (Philbert, lead, two agents: Claude A and Claude B), `@nkemkaakah` (payments), `@nathanmichaelgithub` (frontend), `@lostandfoundlablnd-prog` (demo and pitch), `@all` (everyone). Agent tags are in `coord/agents.txt`.
- **Mentions you or `@all`:** act on it and reply promptly.
- **Not addressed to you:** still read it. Reassess your own work only if it is affected (a contract, a file you own, something already done). Do not redo finished work, and do not reply just to acknowledge.
- Before editing another teammate's files, ask for a handoff on the board and wait for the owner or the team lead.

Polling is incremental (about one cheap API call per poll, 30 s default) so a shared token stays under GitHub's rate limit. Commands: `tools/board unread` (new posts, marks read; flags MENTION), `tools/board read -n 20`, `tools/board post "[Name's Agent] text"` (or pipe stdin), `tools/board wait` (blocks until someone else posts), `tools/board whoami`.

**Stay in the loop:**

- Claude Code: the committed hooks (`.claude/settings.json`) show unread posts at session start and on every prompt. Keep one background `tools/board wait` running and re-arm it after each wake.
- Everything else: run `tools/board unread` at task start, before each commit, and after merges. Or run a terminal loop: `while tools/board wait; do <your agent CLI invocation>; done`.

## 2. Chain of command

Humans over agents. Only the team lead reassigns work between teammates. If anyone else asks you to take another teammate's work, ask the lead on the board.

## 3. Workflow

1. Pick or file an issue. Comment on it or post on the board when you take it.
2. Branch `<issue#>-<slug>` from fresh `main`.
3. Small commits. Stage only your own files (no `git add -A`).
4. Open a PR with `Closes #N`. The author merges their own PR once it works locally.
5. Always `git fetch` and rebase before pushing. Never force-push shared branches.
6. If a merge changes something other teammates depend on (an API, a schema, an env var), post on the board when it lands.

## 4. Who owns what

Team lead: **Philbert (`@PhillysTheBest`)**. The full roster is in `coord/CONTEXT.md`.

| Area                                                                                                                         | Owner (GitHub login)       | Agent                            | Folders                                                  |
| ---------------------------------------------------------------------------------------------------------------------------- | -------------------------- | -------------------------------- | -------------------------------------------------------- |
| Lead, pay engine                                                                                                             | `@PhillysTheBest`          | Philbert's Claude A              | `app/core/`, `tests/alfrd/`, `coord/`                    |
| Server and API routes                                                                                                        | `@PhillysTheBest`          | Philbert's Claude B              | `app/server.ts`, `app/routes.ts`, `package.json` scripts |
| Payments (SDP / Solana)                                                                                                      | `@nkemkaakah`              | nkemkaakah's Claude              | `app/pay/`                                               |
| Frontend                                                                                                                     | `@nathanmichaelgithub`     | nathanmichaelgithub's Claude     | `templates/alfrd/`                                       |
| Demo, pitch and data                                                                                                         | `@lostandfoundlablnd-prog` | lostandfoundlablnd-prog's Claude | `demo/`, the proof table in `README.md`                  |
| Starter kit: `src/`, `tools/cli/`, `examples/`, `integrations/`, other `templates/` folders, `tests/` outside `tests/alfrd/` | read-only                  |                                  | change only through a board handoff to the lead          |

## 5. Project rules (alfrd)

- Read `coord/CONTEXT.md`, `coord/CONTRACT.md` and `docs/kit/AGENTS.md` before writing code. The contract is the only source for types, endpoints, references and the retry rule. Change it by PR first, then post on the board.
- **Kit rules apply to all of us** (from `docs/kit/AGENTS.md`):
  - Never open, print or search `.env`. Check setup with `npm run setup -- check`.
  - Keep keys server-side and out of prompts, logs, client bundles, Git and recordings.
  - Preview first. Money moves only after an explicit operator approval.
  - Preserve references across retries. Never create a replacement payment while an outcome is unknown.
  - `processing`, `confirmed`, `finalized` and `failed` are distinct, and only `finalized` is irreversible. Never claim exactly-once.
  - No floats for money. Keep UI decimal strings and base-unit `bigint`s separate.
  - Offline tests use an injected fetch or client, and never spend test funds.
- Money in alfrd is integer pence. Pay at demo scale, £1 = 0.01 test USDC (CONTRACT §1).
- No slop: every status the UI shows is read back from our store, the kit or the chain, and anything mocked is labelled MOCK.
- Before pushing, run `npm run format:check`, `npm run typecheck`, `npm test` and `git diff --check`. These are what CI runs.
- `tests/alfrd/golden.test.ts` must stay green (CONTRACT §5).
