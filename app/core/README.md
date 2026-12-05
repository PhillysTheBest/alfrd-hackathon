# app/core/: pay engine, store and payslip (Philbert's Claude A)

Plain TypeScript, run directly by Node 22.18+. It has no dependencies and **no SDP calls**. Everyone imports the types from here, so **`types.ts` merges first** (copied from CONTRACT §2).

## Files

| File                               | What it does                                                                                                                                                  |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `types.ts`                         | Worker, Site, TimeEntry, PayRun, PayLine, Payslip, Store, `CIS_PCT`, `LegStatus` (CONTRACT §2, §9)                                                            |
| `time.ts`                          | `minutesWorked(time_in, time_out, break)`, `isoWeek(date)` returning e.g. `"2026-W49"`, `datesInWeek(period)`                                                 |
| `calc.ts`                          | `calcPayRun(store, period, reserveWallet)` (CONTRACT §3), filling `usdc` at demo scale with `formatUnits(BigInt(pence) * 100n)` from `src/payments/values.ts` |
| `hash.ts`                          | `canonicalText(run)`, `timesheetHash(text)` with `node:crypto`, and `references(period, hash)` returning `{ payout, worker(id), reserve }` (CONTRACT §4, §7)  |
| `store.ts`                         | `load()` and `save()` for `ALFRD_DATA_DIR/store.json`. Writes a temp file, then renames. `paidKey(worker_id, period)`.                                        |
| `payslip.ts`                       | `payslipFor(store, worker_id, period)` (CONTRACT §9)                                                                                                          |
| `entries.ts`                       | `createEntry(store, input)`: BAD_TIME, BAD_DATE, NOT_FOUND, DUPLICATE_DAY (CONTRACT §9)                                                                       |
| `runs.ts`                          | `nextRunId`, `alreadyPaid` (§8 step 1), `settleRun` (§8 step 6: paid_keys per confirmed leg, run status from legs), `attention` (§9)                          |
| `../../tests/alfrd/golden.test.ts` | CONTRACT §5, exact pence, USDC strings and hash                                                                                                               |
| `../../tests/alfrd/calc.test.ts`   | the edge cases below                                                                                                                                          |

Tests sit under `tests/alfrd/`, so the kit's `npm test` (`node --test "tests/**/*.test.ts"`) runs them with no change to `package.json`.

## Steps, in order

1. **Types** (10 min). Copy CONTRACT §2 into `types.ts`. Open the PR, merge, and post: `[Philbert's Claude A] app/core/types.ts on main. @all`
2. **Time and calc** (20 min). `minutesWorked` rejects `out <= in` or a non-positive result with `BAD_TIME`. `isoWeek` is ISO-8601 with a Monday start. `calcPayRun` follows §3 exactly, using only integers and `Math.floor`.
3. **Hash** (10 min). Build the canonical text line by line as in §4, then SHA-256 and hex. The golden test must give `1ae16ddf…e543`.
4. **Store and payslip** (20 min).
5. Run `npm run format:check && npm run typecheck && npm test`, then open the PR.

## Acceptance

- [ ] Golden: w_a gross 86900, CIS 17380, net 69520, `usdc "6.952000"`. w_b 72000, 0, 72000, `"7.200000"`. Reserve 17380, `"1.738000"`. Hash matches.
- [ ] `references("2026-W49", hash)` gives `payrun-2026-W49`, `w_a-2026-W49` and `cis-2026-W49-<hash>`, all matching `^[A-Za-z0-9_-]{1,100}$`.
- [ ] The rejected entry `e_b_4` is not in `entry_ids` or the canonical text.
- [ ] A 30% worker: gross 10001 gives CIS 3000 and net 7001 (the floor goes in the worker's favour).
- [ ] Approving an entry in a week with any `paid_keys` entry throws `ALREADY_PAID`.
- [ ] `isoWeek("2026-11-30")` and `isoWeek("2026-12-06")` both give `2026-W49`, and `isoWeek("2026-12-07")` gives `2026-W50`.
