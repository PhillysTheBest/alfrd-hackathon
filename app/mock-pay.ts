// MOCK app/pay for route tests and for `ALFRD_PAY=mock` while app/pay is being built.
// It never calls SDP or Solana. Its signatures are well-formed base58 made of 1s, so they
// pass the kit's format checks but open nothing on Explorer. The server marks every response
// it touches with `X-Alfrd-Mock: pay` so the UI can label it MOCK.
import { explorer } from '../src/solana/transactions.ts';
import { formatUnits, units } from '../src/payments/values.ts';
import type { LegStatus, PayErrorCode, PayRun } from './core/types.ts';
import type { InvoiceStatus } from './extras.ts';
import type { LegCheck, Pay, Tokens } from './routes.ts';

export class MockPayError extends Error {
  readonly code: PayErrorCode;
  constructor(code: PayErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/**
 * What one executeRun call does. A PayErrorCode is thrown as if the batch was not accepted.
 * RESERVE_FAILED: the batch is accepted but the CIS reserve is refused (CONTRACT §7), so the run
 * comes back partially_failed and is retried by a reserve-only pay (§8 0r).
 */
export type MockOutcome = 'accept' | 'RESERVE_FAILED' | PayErrorCode;
export const MOCK_OUTCOMES: readonly MockOutcome[] = [
  'accept',
  'RESERVE_FAILED',
  'ALREADY_PAID',
  'TERMS_CHANGED',
  'INSUFFICIENT_FUNDS',
  'NOT_CONFIGURED',
  'OUTCOME_UNKNOWN',
  'PROVIDER_ERROR',
];

export interface MockPayOptions {
  /** Employer balance in test USDC. */
  balance?: string;
  /** Outcome of each successive executeRun call. Default: accept every call. */
  execute?: MockOutcome[];
  /** What refreshRun reports for every leg. */
  settle?: LegStatus;
  /** Worker ids whose legs fail on refresh. */
  failWorkers?: string[];
  /** Stands in for the chain check. Default: every leg matches. */
  verify?: (signature: string, destination: string, usdc: string) => Promise<LegCheck>;
  /** What invoiceStatus reports for an issued client invoice. Default: paid. */
  invoice?: InvoiceStatus;
}

export interface MockPay extends Pay {
  calls: {
    preview: number;
    execute: Tokens[];
    refresh: number;
    verify: { signature: string; destination: string; usdc: string }[];
    invoices: string[]; // references passed to createInvoice
  };
}

const SIG_TAIL = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const mockSignature = (leg: number) => '1'.repeat(63) + SIG_TAIL[leg % SIG_TAIL.length];

export function createMockPay(options: MockPayOptions = {}): MockPay {
  const outcomes = [...(options.execute ?? [])];
  const calls: MockPay['calls'] = {
    preview: 0,
    execute: [],
    refresh: 0,
    verify: [],
    invoices: [],
  };
  // OUTCOME_UNKNOWN means the provider accepted the batch but the answer was lost.
  const lostAnswers = new Set<string>();
  // Batches the provider accepted, and CIS reserves it refused (RESERVE_FAILED), by reference.
  const accepted = new Set<string>();
  const reserveRefused = new Set<string>();
  const hasReserve = (run: PayRun) => run.totals.cis_pence > 0;
  // An accepted batch is not sent again: a reserve retry (§8 0r) needs only the reserve.
  const total = (run: PayRun) =>
    (accepted.has(run.payout_reference)
      ? 0n
      : run.lines.reduce((sum, l) => sum + units(l.usdc), 0n)) +
    (hasReserve(run) ? units(run.reserve.usdc) : 0n);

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
        payoutToken: accepted.has(run.payout_reference) ? '' : `MOCK-payout-${calls.preview}`,
        reserveToken: hasReserve(run) ? `MOCK-reserve-${calls.preview}` : '',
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
      // payoutToken "" is a reserve-only retry: the batch was accepted before, so its legs stay as they are.
      const reserveOnly = tokens.payoutToken === '';
      accepted.add(run.payout_reference);
      // Like app/pay: an accepted send is "pending" with no error (a reserve retry arrives partially_failed).
      const { error: _old, ...rest } = run;
      const sent: PayRun = {
        ...rest,
        status: 'pending',
        batch_id: run.batch_id ?? `MOCK-${run.payout_reference}`,
        lines: reserveOnly
          ? run.lines
          : run.lines.map((l) => ({ ...l, status: 'processing' as const })),
        reserve: hasReserve(run) ? { ...run.reserve, status: 'processing' as const } : run.reserve,
      };
      if (outcome === 'RESERVE_FAILED' && hasReserve(run)) {
        reserveRefused.add(run.reserve.reference);
        const { signature: _none, ...reserve } = run.reserve;
        return {
          ...sent,
          status: 'partially_failed',
          reserve: { ...reserve, status: 'failed' },
          error: { code: 'PROVIDER_ERROR', message: 'MOCK: CIS reserve refused' },
        };
      }
      reserveRefused.delete(run.reserve.reference);
      return sent;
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
        reserve: !hasReserve(run)
          ? run.reserve
          : reserveRefused.has(run.reserve.reference)
            ? run.reserve // still failed, no signature, until a reserve-only retry
            : { ...run.reserve, status: settle, signature: mockSignature(run.lines.length) },
      };
    },
    async verifyLeg(signature, destination, usdc) {
      calls.verify.push({ signature, destination, usdc });
      if (options.verify) return options.verify(signature, destination, usdc);
      return { matchesExpected: true, rejections: [], explorer: explorer(signature) };
    },
    async createInvoice(invoice) {
      calls.invoices.push(invoice.reference);
      return {
        invoice_id: `MOCK-${invoice.reference}`,
        status: 'awaiting_payment',
        expires_at: new Date(Date.now() + 60 * 60_000).toISOString(),
        payment_url: `https://platform-devnet.solana.com/pay/MOCK-${invoice.reference}`,
      };
    },
    async invoiceStatus(invoice) {
      const status = options.invoice ?? 'paid';
      return status === 'paid' ? { status, signature: mockSignature(invoice.stage) } : { status };
    },
  };
}
