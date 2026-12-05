// MOCK app/pay for route tests and for `ALFRD_PAY=mock` while app/pay is being built.
// It never calls SDP or Solana. Its signatures are well-formed base58 made of 1s, so they
// pass the kit's format checks but open nothing on Explorer. The server marks every response
// it touches with `X-Alfrd-Mock: pay` so the UI can label it MOCK.
import { explorer } from '../src/solana/transactions.ts';
import { formatUnits, units } from '../src/payments/values.ts';
import type { LegStatus, PayErrorCode, PayRun } from './core/types.ts';
import type { LegCheck, Pay, Tokens } from './routes.ts';

export class MockPayError extends Error {
  readonly code: PayErrorCode;
  constructor(code: PayErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export type MockOutcome = 'accept' | 'RESERVE_FAILED' | PayErrorCode;

export interface MockPayOptions {
  /** Employer balance in test USDC. */
  balance?: string;
  /**
   * Outcome of each successive executeRun call. Default: accept every call. RESERVE_FAILED: the
   * batch is accepted but the CIS reserve transfer is refused (CONTRACT §8 0r), and it stays
   * failed on refresh until a reserve-only retry is accepted.
   */
  execute?: MockOutcome[];
  /** What refreshRun reports for every leg. */
  settle?: LegStatus;
  /** Worker ids whose legs fail on refresh. */
  failWorkers?: string[];
  /** Stands in for the chain check. Default: every leg matches. */
  verify?: (signature: string, destination: string, usdc: string) => Promise<LegCheck>;
}

export interface MockPay extends Pay {
  calls: {
    preview: number;
    execute: Tokens[];
    refresh: number;
    verify: { signature: string; destination: string; usdc: string }[];
  };
}

const SIG_TAIL = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const mockSignature = (leg: number) => '1'.repeat(63) + SIG_TAIL[leg % SIG_TAIL.length];

export function createMockPay(options: MockPayOptions = {}): MockPay {
  const outcomes = [...(options.execute ?? [])];
  const calls: MockPay['calls'] = { preview: 0, execute: [], refresh: 0, verify: [] };
  // OUTCOME_UNKNOWN means the provider accepted the batch but the answer was lost.
  const lostAnswers = new Set<string>();
  // Like app/pay: a batch the provider accepted is never previewed or sent again.
  const acceptedBatches = new Set<string>();
  // Reserve references whose transfer was refused and not yet retried.
  const failedReserves = new Set<string>();
  const sendsPayout = (run: PayRun) => !acceptedBatches.has(run.payout_reference);
  const total = (run: PayRun) =>
    (sendsPayout(run) ? run.lines.reduce((sum, l) => sum + units(l.usdc), 0n) : 0n) +
    (run.totals.cis_pence > 0 ? units(run.reserve.usdc) : 0n);

  return {
    calls,
    async previewRun(run) {
      calls.preview++;
      const balance = units(options.balance ?? '100.000000');
      if (balance < total(run))
        throw new MockPayError(
          'INSUFFICIENT_FUNDS',
          `MOCK: employer has ${formatUnits(balance)} test USDC, run needs ${formatUnits(total(run))}`,
        );
      return {
        // Empty once the batch was accepted: only the reserve is left to send (§8 0r).
        payoutToken: sendsPayout(run) ? `MOCK-payout-${calls.preview}` : '',
        reserveToken: run.totals.cis_pence > 0 ? `MOCK-reserve-${calls.preview}` : '',
        balance: formatUnits(balance),
        fees: null,
      };
    },
    async executeRun(run, tokens) {
      calls.execute.push(tokens);
      const outcome = outcomes.shift() ?? 'accept';
      if (outcome === 'OUTCOME_UNKNOWN') lostAnswers.add(run.payout_reference);
      if (outcome !== 'accept' && outcome !== 'RESERVE_FAILED')
        throw new MockPayError(outcome, `MOCK: ${outcome}`);
      const { error: _drop, ...rest } = run;
      if (tokens.payoutToken === '') {
        // Reserve-only retry: the batch is left alone, under the same reserve reference.
        if (outcome === 'RESERVE_FAILED')
          return {
            ...run,
            error: { code: 'PROVIDER_ERROR', message: 'CIS reserve: MOCK: RESERVE_FAILED' },
          };
        failedReserves.delete(run.reserve.reference);
        return { ...rest, status: 'pending', reserve: { ...run.reserve, status: 'processing' } };
      }
      acceptedBatches.add(run.payout_reference);
      const lines = run.lines.map((l) => ({ ...l, status: 'processing' as const }));
      if (outcome === 'RESERVE_FAILED' && run.totals.cis_pence > 0) {
        failedReserves.add(run.reserve.reference);
        return {
          ...rest,
          status: 'partially_failed',
          batch_id: `MOCK-${run.payout_reference}`,
          lines,
          reserve: { ...run.reserve, status: 'failed' },
          error: { code: 'PROVIDER_ERROR', message: 'CIS reserve: MOCK: RESERVE_FAILED' },
        };
      }
      return {
        ...run,
        batch_id: `MOCK-${run.payout_reference}`,
        lines,
        reserve:
          run.totals.cis_pence > 0
            ? { ...run.reserve, status: 'processing' as const }
            : run.reserve,
      };
    },
    async refreshRun(run) {
      calls.refresh++;
      if (!run.batch_id && !lostAnswers.has(run.payout_reference))
        throw new MockPayError('OUTCOME_UNKNOWN', 'MOCK: no batch found yet');
      const settle = options.settle ?? 'confirmed';
      return {
        ...run,
        batch_id: run.batch_id ?? `MOCK-${run.payout_reference}`,
        lines: run.lines.map((l, i) =>
          options.failWorkers?.includes(l.worker_id)
            ? { ...l, status: 'failed' as const, error: 'MOCK: recipient failed' }
            : { ...l, status: settle, signature: mockSignature(i) },
        ),
        reserve:
          run.totals.cis_pence > 0 && !failedReserves.has(run.reserve.reference)
            ? { ...run.reserve, status: settle, signature: mockSignature(run.lines.length) }
            : run.reserve,
      };
    },
    async verifyLeg(signature, destination, usdc) {
      calls.verify.push({ signature, destination, usdc });
      if (options.verify) return options.verify(signature, destination, usdc);
      return { matchesExpected: true, rejections: [], explorer: explorer(signature) };
    },
  };
}
