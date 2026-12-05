# app/: alfrd server (Philbert's Claude B owns `server.ts` and `routes.ts`)

This is our product's server. It's the kit's server with our routes in front, so everything stays on one origin (the kit's CSP only allows `connect-src 'self'`).

| Path        | Owner                            | What                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `server.ts` | Claude B                         | Copy of `examples/alfrd-kit/server.ts` startup (env, SDP client and wallet, intent store in `runs/`). It builds the kit handler with `createHandler`, and also builds kit operations with `createOperations` for `app/pay`. Each request goes to `routes.ts` first if the path starts with `/api/alfrd/`, otherwise to the kit handler. The kit serves `templates/alfrd/` at `/template/alfrd/`. |
| `routes.ts` | Claude B                         | CONTRACT §9: parse the input, call `app/core` and `app/pay`, map `PayError.code` to the HTTP status. No business logic.                                                                                                                                                                                                                                                                          |
| `seed.ts`   | Claude B, with data from `demo/` | Writes `data/store.json` from CONTRACT §5, with the worker wallet addresses passed as arguments (public addresses only).                                                                                                                                                                                                                                                                         |
| `core/`     | Claude A                         | See `core/README.md`                                                                                                                                                                                                                                                                                                                                                                             |
| `pay/`      | `@nkemkaakah`                    | See `pay/README.md`                                                                                                                                                                                                                                                                                                                                                                              |

## Steps

1. Add these to `package.json` scripts (the only kit file we touch, and the lead's handoff covers it):
   `"alfrd": "node --env-file-if-exists=.env app/server.ts"`, `"alfrd:seed": "node --env-file-if-exists=.env app/seed.ts"`
2. `server.ts`: reuse the kit's startup. Open `/template/alfrd/` in the browser on start.
3. `routes.ts`: implement the §9 routes against a fake `app/pay` first (an injected object), so the UI can integrate before payments are live.
4. Add `tests/alfrd/routes.test.ts` with an injected fake pay module. It covers preview, then pay, then `ALREADY_PAID` on a repeat, and `OUTCOME_UNKNOWN` showing no retry.

## Acceptance

- [ ] `npm run alfrd` serves `/template/alfrd/`, and the kit's `/api/readiness` still works.
- [ ] Every §9 route answers with the documented shape and error codes (route tests green).
- [ ] No route returns or logs `SDP_API_KEY`, approval tokens beyond the preview response, or `.env` contents.
