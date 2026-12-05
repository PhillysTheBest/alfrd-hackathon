// alfrd payments (CONTRACT §7, §8). A thin layer over the kit's operations: every send goes
// through createOperations, which saves an intent before calling SDP and locks per reference.
import { randomBytes } from 'node:crypto';
import { hashInput, type IntentStore, type Kind } from '../../examples/alfrd-kit/intents.ts';
import {
  createOperations,
  OperationError,
  parseInvoice,
  parsePayout,
  parseTransfer,
} from '../../examples/alfrd-kit/operations.ts';
import { ApiError, type Client, type Fetch } from '../../src/payments/client.ts';
import { invoiceStatus as kitInvoiceStatus } from '../../src/payments/invoices.ts';
import { getPayout } from '../../src/payments/payouts.ts';
import { getTransfer } from '../../src/payments/transfers.ts';
import { formatUnits, units } from '../../src/payments/values.ts';
import { balance, type Wallet } from '../../src/payments/wallets.ts';
import { inspectTransaction } from '../../src/solana/transactions.ts';
import type { LegStatus, PayErrorCode, PayRun } from '../core/types.ts';

export type { PayErrorCode };

export class PayError extends Error {
  readonly code: PayErrorCode;
  /** For ALREADY_PAID: the run as the kit last recorded it, so the original result can be shown. */
  readonly run: PayRun | undefined;
  constructor(code: PayErrorCode, message: string, run?: PayRun) {
    super(message);
    this.name = 'PayError';
    this.code = code;
    this.run = run;
  }
}

type Operations = Pick<ReturnType<typeof createOperations>, 'preview' | 'execute'>;

export interface PayDeps {
  /** One shared instance: its approval tokens live in memory between preview and execute. */
  operations: Operations;
  sdp: () => { client: Client; wallet: Wallet };
  /** The same intent store the operations were built with. */
  intents: IntentStore;
  fetcher?: Fetch;
}

/**
 * Same shape as Tokens in app/routes.ts. An empty token (CONTRACT v1.2 §7) means that leg has
 * nothing to send: SDP already accepted it, or for the reserve, the week has no CIS.
 */
export interface RunTokens {
  payoutToken: string;
  reserveToken: string;
}

export interface LegCheck {
  matchesExpected: boolean;
  rejections: { code: string; reason: string }[];
  explorer: string;
}

/** The fields of a CONTRACT v1.4 ClientInvoice that app/pay needs. reference is the invoice id. */
export interface InvoiceRequest {
  reference: string;
  usdc: string;
}

export type InvoiceStatus =
  'draft' | 'awaiting_payment' | 'paid' | 'canceled' | 'expired' | 'unknown';

export interface InvoiceCreated {
  invoice_id: string;
  /**
   * SDP's hosted payer link. Anyone with it can pay the invoice, so the kit shows it once and
   * never stores it: it is null on a repeat call for an invoice SDP already accepted.
   */
  payment_url: string | null;
  status: InvoiceStatus;
  /** When SDP lets the payer link lapse (24 h after creation). */
  expires_at?: string;
  /** true when SDP had already accepted this reference and nothing new was created. */
  repeated: boolean;
}

export interface InvoiceState {
  status: InvoiceStatus;
  invoice_id?: string;
  /** The transfer that paid the invoice, once SDP links one. */
  signature?: string;
  transfer_status?: LegStatus;
}

/** The kit's invoice expiry window is 15 to 1440 minutes. */
const INVOICE_MINUTES = 1440;

const INVOICE_STATUSES: readonly string[] = ['awaiting_payment', 'paid', 'canceled', 'expired'];
const invoiceState = (v: unknown): InvoiceStatus =>
  typeof v === 'string' && INVOICE_STATUSES.includes(v) ? (v as InvoiceStatus) : 'unknown';

const expiry = (detail: unknown): { expires_at?: string } => {
  const at = obj(detail).expiresAt;
  return typeof at === 'string' ? { expires_at: at } : {};
};

interface KitView {
  providerId?: unknown;
  detail?: unknown;
  repeated?: unknown;
}
type LegOutcome =
  | { ok: true; view: KitView; repeated: boolean }
  | { ok: false; code: PayErrorCode; message: string };

const needsReserve = (run: PayRun) => run.totals.cis_pence > 0;
const payoutBody = (run: PayRun) => ({
  reference: run.payout_reference,
  recipients: run.lines.map((l) => ({
    reference: l.reference,
    destination: l.wallet,
    amount: l.usdc,
  })),
});
const reserveBody = (run: PayRun) => ({
  reference: run.reserve.reference,
  destination: run.reserve.wallet,
  amount: run.reserve.usdc,
});
const message = (e: unknown) => (e instanceof Error ? e.message : 'Unexpected error');
const obj = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : {};

const LEG_STATUSES: readonly string[] = [
  'pending',
  'processing',
  'confirmed',
  'finalized',
  'failed',
];
function legStatus(v: unknown): LegStatus {
  if (v === 'archived') return 'failed';
  return typeof v === 'string' && LEG_STATUSES.includes(v) ? (v as LegStatus) : 'pending';
}
// A leg is only reported settled once there is a transaction to show for it: settleRun writes
// paid_keys from the signature, and the payslip links to it.
function signed(status: LegStatus, signature: string | undefined): LegStatus {
  return (status === 'confirmed' || status === 'finalized') && !signature ? 'processing' : status;
}
// "submitted" is written just before the SDP call; left behind, the process stopped mid-call.
// Either way SDP's answer was never recorded, so the leg is checked, never resent.
const noAnswer = (status: string | undefined) => status === 'unknown' || status === 'submitted';

export function createPay(deps: PayDeps) {
  const { operations, intents } = deps;

  function configured() {
    try {
      return deps.sdp();
    } catch (e) {
      throw new PayError('NOT_CONFIGURED', message(e));
    }
  }

  const payoutTerms = (run: PayRun, wallet: Wallet) =>
    parsePayout(payoutBody(run), wallet.address).terms;
  const reserveTerms = (run: PayRun) => parseTransfer(reserveBody(run)).terms;

  /** The kit's saved intent for a reference. A different input hash means the hours changed after sending. */
  async function prior(kind: Kind, reference: string, terms: unknown) {
    const found = await intents.read(kind, reference);
    if (found && found.inputHash !== hashInput(terms))
      throw new PayError(
        'TERMS_CHANGED',
        `${reference} was already sent with different amounts. A paid week is closed.`,
      );
    return found;
  }

  async function kitPreview(kind: 'payout' | 'transfer', body: Record<string, unknown>) {
    let result: unknown;
    try {
      result = await operations.preview(kind, body);
    } catch (e) {
      if (e instanceof OperationError && e.status === 409)
        throw new PayError('TERMS_CHANGED', e.message);
      if (e instanceof OperationError && e.status === 503)
        throw new PayError('NOT_CONFIGURED', e.message);
      throw e;
    }
    const r = obj(result);
    if (typeof r.token === 'string') return r.token;
    const notes = obj(r.preview).notes;
    throw new PayError(
      'NOT_CONFIGURED',
      Array.isArray(notes) && notes.length ? notes.join(' ') : `The kit refused the ${kind}.`,
    );
  }

  async function sendLeg(
    kind: Kind,
    reference: string,
    terms: unknown,
    token: string,
  ): Promise<LegOutcome> {
    const found = await prior(kind, reference, terms);
    // The kit would resend an intent whose outcome is unknown; we refuse until status resolves it.
    if (noAnswer(found?.status))
      return {
        ok: false,
        code: 'OUTCOME_UNKNOWN',
        message: `No answer is recorded for ${reference}. Check status; do not resend.`,
      };
    if (found?.status === 'accepted')
      return {
        ok: true,
        repeated: true,
        view: { providerId: found.providerId, detail: found.result },
      };
    // Nothing was sent for a missing or expired approval, so the same references can be retried.
    const notSent = `The approval for ${reference} is missing or expired. Preview again; nothing was sent.`;
    if (!token) return { ok: false, code: 'PROVIDER_ERROR', message: notSent };
    try {
      const view = obj(await operations.execute({ token })) as KitView;
      return { ok: true, view, repeated: view.repeated === true };
    } catch (e) {
      if (e instanceof OperationError) {
        if (e.status === 503) throw new PayError('NOT_CONFIGURED', e.message);
        if (e.status === 400) return { ok: false, code: 'PROVIDER_ERROR', message: notSent };
        if (e.status !== 409) throw e;
        await prior(kind, reference, terms);
        // A 409 with unchanged terms is the kit's send-time review (balance or recipient).
        return { ok: false, code: 'INSUFFICIENT_FUNDS', message: e.message };
      }
      if (e instanceof ApiError) {
        const after = await intents.read(kind, reference);
        return after?.status === 'error'
          ? { ok: false, code: 'PROVIDER_ERROR', message: e.message }
          : {
              ok: false,
              code: 'OUTCOME_UNKNOWN',
              message: `${e.message}. We don't know yet if SDP accepted ${reference}; check status.`,
            };
      }
      throw e;
    }
  }

  function applyPayout(run: PayRun, view: KitView) {
    if (typeof view.providerId === 'string') run.batch_id = view.providerId;
    const recipients = obj(view.detail).recipients;
    if (!Array.isArray(recipients)) return;
    for (const line of run.lines) {
      const r = recipients.map(obj).find((x) => x.reference === line.reference);
      if (!r) continue;
      line.status = legStatus(r.status);
      if (typeof r.error === 'string') line.error = r.error;
    }
  }

  function applyReserve(run: PayRun, view: KitView) {
    const d = obj(view.detail);
    run.reserve.status = legStatus(d.transferStatus);
    if (typeof d.signature === 'string') run.reserve.signature = d.signature;
  }

  /** CONTRACT §7. Kit previews for the legs still to send. Sends nothing. */
  async function previewRun(run: PayRun): Promise<RunTokens & { balance: string; fees: null }> {
    const { client, wallet } = configured();
    const payout = await prior('payout', run.payout_reference, payoutTerms(run, wallet));
    const reserve = needsReserve(run)
      ? await prior('transfer', run.reserve.reference, reserveTerms(run))
      : null;
    for (const [leg, found] of [
      ['payout', payout],
      ['reserve', reserve],
    ] as const)
      if (noAnswer(found?.status))
        throw new PayError(
          'OUTCOME_UNKNOWN',
          `The ${leg} for ${run.period} has no recorded answer. Check status before anything else.`,
        );
    const sendPayout = payout?.status !== 'accepted';
    const sendReserve = needsReserve(run) && reserve?.status !== 'accepted';
    if (!sendPayout && !sendReserve)
      throw new PayError(
        'ALREADY_PAID',
        `${run.period} was already sent. Nothing will be paid again.`,
      );

    let need = 0n;
    if (sendPayout) for (const l of run.lines) need += units(l.usdc);
    if (sendReserve) need += units(run.reserve.usdc);
    const have = await balance(client, wallet);
    if (have < need)
      throw new PayError(
        'INSUFFICIENT_FUNDS',
        `The employer wallet holds ${formatUnits(have)} test USDC and this run needs ${formatUnits(need)}.`,
      );

    return {
      payoutToken: sendPayout ? await kitPreview('payout', payoutBody(run)) : '',
      reserveToken: sendReserve ? await kitPreview('transfer', reserveBody(run)) : '',
      balance: formatUnits(have),
      // SDP estimates batch fees only once recipients are registered, which happens at execute.
      fees: null,
    };
  }

  /**
   * CONTRACT §7, §8 step 5. Payout first, then the reserve. Returns a copy of the run.
   * Throws PayError when nothing was accepted (the routes map the code). Once the batch is
   * accepted it never throws for the reserve: a reserve problem is recorded on the run instead.
   */
  async function executeRun(run: PayRun, tokens: RunTokens): Promise<PayRun> {
    const out = structuredClone(run);
    delete out.error;
    const { wallet } = configured();

    const payout = await sendLeg(
      'payout',
      run.payout_reference,
      payoutTerms(run, wallet),
      tokens.payoutToken,
    );
    if (!payout.ok) throw new PayError(payout.code, payout.message);
    applyPayout(out, payout.view);
    let repeated = payout.repeated;

    if (needsReserve(run)) {
      let reserve: LegOutcome;
      try {
        reserve = await sendLeg(
          'transfer',
          run.reserve.reference,
          reserveTerms(run),
          tokens.reserveToken,
        );
      } catch (e) {
        reserve = {
          ok: false,
          code: e instanceof PayError ? e.code : 'PROVIDER_ERROR',
          message: message(e),
        };
      }
      if (!reserve.ok) {
        const unknown = reserve.code === 'OUTCOME_UNKNOWN';
        if (!unknown) out.reserve.status = 'failed';
        out.status = unknown ? 'unknown' : 'partially_failed';
        out.error = { code: reserve.code, message: `CIS reserve: ${reserve.message}` };
        return out;
      }
      applyReserve(out, reserve.view);
      repeated &&= reserve.repeated;
    }

    if (repeated)
      throw new PayError(
        'ALREADY_PAID',
        `${run.period} was already sent. Nothing was paid again.`,
        out,
      );
    out.status = 'pending';
    return out;
  }

  /**
   * The provider id the kit saved for a leg. null: never sent, or SDP refused it (nothing to read).
   * Throws OUTCOME_UNKNOWN when a send was attempted but SDP's answer was never recorded.
   */
  async function providerId(kind: Kind, reference: string, period: string) {
    const found = await intents.read(kind, reference);
    if (!found || found.status === 'error') return null;
    if (found.providerId) return found.providerId;
    throw new PayError(
      'OUTCOME_UNKNOWN',
      `SDP has no record we can read yet for ${period}. Check again; do not resend.`,
    );
  }

  /**
   * CONTRACT §7, §8 step 6. Reads the batch and the reserve transfer from SDP (one call each, no
   * chain RPC) and writes each leg's status and signature. Never sends. Core's settleRun then
   * writes paid_keys and the final run status. Throws OUTCOME_UNKNOWN while SDP has no record of
   * a leg that was sent.
   */
  async function refreshRun(run: PayRun): Promise<PayRun> {
    const out = structuredClone(run);
    const { client } = configured();

    const batchId = await providerId('payout', run.payout_reference, run.period);
    const reserveId = needsReserve(run)
      ? await providerId('transfer', run.reserve.reference, run.period)
      : null;

    if (batchId) {
      out.batch_id = batchId;
      const batch = await getPayout(client, batchId);
      for (const line of out.lines) {
        const r = batch.recipients.find((x) => x.reference === line.reference);
        if (!r) continue;
        // SDP may not list a recipient's transfer in the batch; then it is read on its own.
        const t = r.transferId
          ? (batch.transfers.find((x) => x.id === r.transferId) ??
            (await getTransfer(client, r.transferId)))
          : undefined;
        if (t?.signature) line.signature = t.signature;
        line.status = signed(
          r.status === 'failed' || r.status === 'archived' || !t ? legStatus(r.status) : t.status,
          line.signature,
        );
        const error = r.error ?? t?.error;
        if (error) line.error = error;
        else delete line.error;
      }
    }

    if (reserveId) {
      const t = await getTransfer(client, reserveId);
      if (t.signature) out.reserve.signature = t.signature;
      out.reserve.status = signed(t.status, out.reserve.signature);
      if (t.status === 'failed')
        out.error = {
          code: 'PROVIDER_ERROR',
          message: `CIS reserve transfer failed: ${t.error ?? 'no reason given by SDP'}`,
        };
    }

    if (out.error?.code === 'OUTCOME_UNKNOWN') delete out.error;
    if (out.status === 'unknown') out.status = 'pending';
    return out;
  }

  /** CONTRACT §7. Chain check for one leg against the finalized transaction. */
  async function verifyLeg(
    signature: string,
    destination: string,
    usdc: string,
  ): Promise<LegCheck> {
    const r = await inspectTransaction(signature, { destination, amount: usdc }, deps.fetcher);
    if (!('rejections' in r) || !r.rejections)
      return {
        matchesExpected: false,
        rejections: [
          {
            code: 'not_finalized',
            reason: 'Not finalized yet, or devnet RPC does not have it. Check again shortly.',
          },
        ],
        explorer: r.explorer,
      };
    return {
      matchesExpected: r.matchesExpected === true,
      rejections: r.rejections,
      explorer: r.explorer,
    };
  }

  const invoiceBody = (inv: InvoiceRequest) => ({
    reference: inv.reference,
    amount: inv.usdc,
    minutes: INVOICE_MINUTES,
  });

  /**
   * CONTRACT v1.4. Creates the SDP payment request for one invoice stage, through the kit's
   * preview and execute, so the intent is saved before SDP is called. Idempotent by reference: an
   * accepted invoice is returned with repeated: true, and an unanswered one is never resent.
   */
  async function createInvoice(inv: InvoiceRequest): Promise<InvoiceCreated> {
    configured();
    let terms: unknown;
    try {
      terms = parseInvoice(invoiceBody(inv), Date.now()).terms;
    } catch (e) {
      throw new PayError('PROVIDER_ERROR', `Invoice ${inv.reference}: ${message(e)}`);
    }
    const found = await prior('invoice', inv.reference, terms);
    if (noAnswer(found?.status))
      throw new PayError(
        'OUTCOME_UNKNOWN',
        `No answer is recorded for invoice ${inv.reference}. Check its status; do not resend.`,
      );
    if (found?.status === 'accepted' && found.providerId)
      return {
        invoice_id: found.providerId,
        payment_url: null,
        status: invoiceState(obj(found.result).invoiceStatus),
        ...expiry(found.result),
        repeated: true,
      };

    let view: Record<string, unknown>;
    try {
      const preview = obj(await operations.preview('invoice', invoiceBody(inv)));
      if (typeof preview.token !== 'string')
        throw new PayError('PROVIDER_ERROR', `The kit refused invoice ${inv.reference}.`);
      view = obj(await operations.execute({ token: preview.token }));
    } catch (e) {
      if (e instanceof OperationError) {
        if (e.status === 503) throw new PayError('NOT_CONFIGURED', e.message);
        if (e.status === 409) throw new PayError('TERMS_CHANGED', e.message);
        throw new PayError('PROVIDER_ERROR', e.message);
      }
      if (e instanceof ApiError) {
        const after = await intents.read('invoice', inv.reference);
        if (after?.status === 'error') throw new PayError('PROVIDER_ERROR', e.message);
        throw new PayError(
          'OUTCOME_UNKNOWN',
          `${e.message}. We don't know yet if SDP created invoice ${inv.reference}; check status.`,
        );
      }
      throw e;
    }
    if (typeof view.providerId !== 'string')
      throw new PayError('OUTCOME_UNKNOWN', `SDP gave no id for invoice ${inv.reference}.`);
    return {
      invoice_id: view.providerId,
      payment_url: typeof view.paymentUrl === 'string' ? view.paymentUrl : null,
      status: invoiceState(obj(view.detail).invoiceStatus),
      ...expiry(view.detail),
      repeated: view.repeated === true,
    };
  }

  /**
   * CONTRACT v1.4. One SDP read for the invoice, plus one for its paying transfer once SDP links
   * it. Never creates anything. draft: nothing was created yet, or SDP refused it (safe to create).
   */
  async function invoiceStatus(inv: InvoiceRequest): Promise<InvoiceState> {
    const found = await intents.read('invoice', inv.reference);
    if (!found || found.status === 'error' || found.status === 'planned')
      return { status: 'draft' };
    if (!found.providerId) return { status: 'unknown' };
    const { client } = configured();
    const { invoice, transfer } = await kitInvoiceStatus(client, found.providerId);
    const out: InvoiceState = { status: invoiceState(invoice.status), invoice_id: invoice.id };
    if (transfer) {
      out.transfer_status = legStatus(transfer.status);
      if (transfer.signature) out.signature = transfer.signature;
    }
    return out;
  }

  return { previewRun, executeRun, refreshRun, verifyLeg, createInvoice, invoiceStatus };
}

export interface KitPayOptions {
  client?: Client | undefined;
  wallet?: Wallet | undefined;
  projectId: string | undefined;
  /** Share the kit's intent store (runs/) so the kit's own pages see the same intents. */
  intents: IntentStore;
  fetcher?: Fetch;
}

/** Wiring for app/server.ts: the kit's operations, built the way the kit's handler builds them. */
export function createKitPay(options: KitPayOptions) {
  const sdp = () => {
    if (!options.client || !options.wallet)
      throw new PayError(
        'NOT_CONFIGURED',
        'Payments are not configured. Run "npm run setup -- check".',
      );
    return { client: options.client, wallet: options.wallet };
  };
  const fetcher = options.fetcher ? { fetcher: options.fetcher } : {};
  const operations = createOperations({
    sdp,
    projectId: options.projectId,
    store: options.intents,
    now: Date.now,
    newToken: () => randomBytes(24).toString('hex'),
    approvalMs: 5 * 60_000,
    ...fetcher,
  });
  return createPay({ operations, sdp, intents: options.intents, ...fetcher });
}
