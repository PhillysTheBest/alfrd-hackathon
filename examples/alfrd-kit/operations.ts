import { randomBytes } from 'node:crypto';
import { ApiError, type Client, type Fetch } from '../../src/payments/client.ts';
import { createInvoice, invoiceStatus } from '../../src/payments/invoices.ts';
import { executePayout, getPayout, preparePayout } from '../../src/payments/payouts.ts';
import { registerRecipient } from '../../src/payments/recipients.ts';
import {
  activateSubscription,
  cancelSubscription,
  collectSubscription,
  createSubscription,
  getSubscription,
  prepareSubscription,
} from '../../src/payments/subscriptions.ts';
import { getTransfer, sendPayment } from '../../src/payments/transfers.ts';
import {
  address,
  DEMO_MAX,
  demoAmount,
  formatUnits,
  note,
  periodHours,
  record,
  units,
} from '../../src/payments/values.ts';
import { balance, type Wallet } from '../../src/payments/wallets.ts';
import { explorer } from '../../src/solana/transactions.ts';
import { chainEvidence } from '../../tools/cli/common.ts';
import { hashInput, type Intent, type IntentStore, type Kind } from './intents.ts';
import { review } from './policy.ts';

export class OperationError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const reference = (v: unknown, label = 'Reference') => {
  if (typeof v !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(v))
    throw new Error(`${label}: use 1-100 letters, numbers, - or _`);
  return v;
};

export interface Transfer {
  reference: string;
  destination: string;
  amount: string;
}
function labelled<T>(label: string, parse: () => T): T {
  try {
    return parse();
  } catch (e) {
    throw new Error(`${label}: ${e instanceof Error ? e.message : 'invalid'}`);
  }
}
export function parseTransfer(body: Record<string, unknown>) {
  const input: Transfer = {
    reference: reference(body.reference),
    destination: labelled('Recipient', () => address(body.destination)),
    amount: labelled('Amount', () => demoAmount(body.amount)),
  };
  return { input, terms: input };
}

export interface Payout {
  reference: string;
  recipients: { reference: string; destination: string; amount: string }[];
}
export function parsePayout(body: Record<string, unknown>, from: string) {
  const rows = body.recipients;
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 10)
    throw new Error('Add 1-10 recipients');
  const seen = new Set<string>();
  const refs = new Set<string>();
  let total = 0n;
  const recipients = rows.map((row, i) => {
    const r = record(row);
    const parsed = {
      reference: reference(r.reference, `Recipient ${i + 1} reference`),
      destination: labelled(`Recipient ${i + 1} address`, () => address(r.destination)),
      amount: demoAmount(r.amount),
    };
    if (parsed.destination === from) throw new Error(`Recipient ${i + 1} is the source wallet`);
    if (seen.has(parsed.destination) || refs.has(parsed.reference))
      throw new Error(`Recipient ${i + 1} duplicates another row`);
    seen.add(parsed.destination);
    refs.add(parsed.reference);
    total += units(parsed.amount);
    return parsed;
  });
  if (total > DEMO_MAX) throw new Error('Batch exceeds 100 test USDC');
  const input: Payout = { reference: reference(body.reference), recipients };
  return { input, terms: input, total: formatUnits(total) };
}
export function parseInvoice(body: Record<string, unknown>, nowMs: number) {
  const minutes = body.minutes;
  if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 15 || minutes > 1440)
    throw new Error('Expiry: choose 15 to 1440 minutes');
  const terms = { reference: reference(body.reference), amount: demoAmount(body.amount) };
  return {
    terms,
    input: { ...terms, expiresAt: new Date(nowMs + minutes * 60_000).toISOString() },
  };
}
export function parseSubscription(body: Record<string, unknown>, from: string) {
  const destination = address(body.destination);
  if (destination === from) throw new Error('Choose a different recipient');
  const input = {
    reference: reference(body.reference),
    destination,
    amount: demoAmount(body.amount),
    periodHours: periodHours(body.periodHours),
  };
  return { input, terms: input };
}
const ACTIONS = ['activate', 'collect', 'cancel'] as const;
type Action = (typeof ACTIONS)[number];

type Approved =
  | { kind: 'transfer'; input: Transfer }
  | { kind: 'payout'; input: Payout }
  | { kind: 'invoice'; input: { reference: string; amount: string; expiresAt: string } }
  | { kind: 'subscription'; input: ReturnType<typeof parseSubscription>['input'] }
  | { kind: 'action'; input: { reference: string; action: Action; updatedAt: string } };
interface Approval {
  approved: Approved;
  expires: number;
}

export interface OperationDeps {
  sdp(): { client: Client; wallet: Wallet };
  projectId: string | undefined;
  store: IntentStore;
  now: () => number;
  newToken: () => string;
  approvalMs: number;
  fetcher?: Fetch | undefined;
}

export function createOperations(deps: OperationDeps) {
  const { store } = deps;
  const approvals = new Map<string, Approval>();
  const stamp = () => new Date(deps.now()).toISOString();

  const project = () => {
    if (!deps.projectId) throw new OperationError(503, 'Set SDP_PROJECT_ID in .env and restart.');
    return deps.projectId;
  };
  function approve(approved: Approved): string {
    for (const [token, a] of approvals)
      if (a.expires < deps.now() || approvals.size >= 50) approvals.delete(token);
    const token = deps.newToken();
    approvals.set(token, { approved, expires: deps.now() + deps.approvalMs });
    return token;
  }
  async function existing(kind: Kind, ref: string, terms: unknown): Promise<Intent | null> {
    const found = await store.read(kind, ref);
    if (found && found.inputHash !== hashInput(terms))
      throw new OperationError(
        409,
        'That reference already belongs to different terms. Choose a new reference.',
      );
    return found;
  }
  const repeat = (found: Intent | null) => (found ? found.status : null);

  async function settle(base: Intent, work: () => Promise<Partial<Intent>>) {
    try {
      return await store.write({ ...base, ...(await work()), updatedAt: stamp() });
    } catch (e) {
      const unknown = !(e instanceof ApiError) || e.outcomeUnknown;
      const message = e instanceof Error ? e.message : 'Unexpected error';
      await store.write({
        ...base,
        status: unknown ? 'unknown' : 'error',
        failure: note(message) ?? 'Failed',
        updatedAt: stamp(),
      });
      throw e instanceof ApiError ? e : new ApiError(message, null, true);
    }
  }
  async function begin(kind: Kind, ref: string, input: Record<string, unknown>, terms: unknown) {
    const prior = await existing(kind, ref, terms);
    const now = stamp();
    const stored = prior?.input ?? input;
    const intent: Intent = {
      schema: 1,
      kind,
      reference: ref,
      inputHash: hashInput(terms),
      input: stored,
      status: 'submitted',
      providerId: prior?.providerId ?? null,
      result: prior?.result ?? null,
      failure: null,
      createdAt: prior?.createdAt ?? now,
      updatedAt: now,
    };
    return { prior, intent: await store.write(intent) };
  }

  const view = (intent: Intent, extra: Record<string, unknown> = {}) => ({
    ...(intent.kind === 'transfer' ? transferRow(intent) : {}),
    kind: intent.kind,
    reference: intent.reference,
    status: intent.status,
    providerId: intent.providerId,
    failure: intent.failure,
    updatedAt: intent.updatedAt,
    detail: intent.result,
    ...extra,
  });

  async function preview(
    kind: 'transfer' | 'payout' | 'invoice' | 'subscription' | 'action',
    body: Record<string, unknown>,
  ) {
    const { client, wallet } = deps.sdp();
    const field = <T>(work: () => T): T => {
      try {
        return work();
      } catch (e) {
        throw new OperationError(400, e instanceof Error ? e.message : 'Invalid input');
      }
    };
    if (kind === 'transfer') {
      const parsed = field(() => parseTransfer(body));
      const prior = await existing('transfer', parsed.input.reference, parsed.terms);
      const available = formatUnits(await balance(client, wallet));
      const verdict = await review({ ...parsed.input, from: wallet.address, available });
      const summary = {
        kind,
        ...parsed.input,
        from: wallet.address,
        available,
        repeat: repeat(prior),
        notes: verdict.notes,
        ok: verdict.ok,
      };
      return verdict.ok
        ? { preview: summary, token: approve({ kind, input: parsed.input }) }
        : { preview: summary };
    }
    if (kind === 'payout') {
      const parsed = field(() => parsePayout(body, wallet.address));
      const prior = await existing('payout', parsed.input.reference, parsed.terms);
      const available = await balance(client, wallet);
      const notes: string[] = [];
      if (units(parsed.total) > available) notes.push('The wallet does not hold enough test USDC.');
      if (!wallet.canExecute) notes.push('The wallet cannot send.');
      const summary = {
        kind,
        ...parsed.input,
        total: parsed.total,
        from: wallet.address,
        available: formatUnits(available),
        repeat: repeat(prior),
        notes,
        ok: notes.length === 0,
      };
      return notes.length
        ? { preview: summary }
        : { preview: summary, token: approve({ kind, input: parsed.input }) };
    }
    if (kind === 'invoice') {
      const parsed = field(() => parseInvoice(body, deps.now()));
      const prior = await existing('invoice', parsed.terms.reference, parsed.terms);
      const input = prior ? (prior.input as typeof parsed.input) : parsed.input;
      const summary = {
        kind,
        ...input,
        to: wallet.address,
        repeat: repeat(prior),
        notes: [],
        ok: true,
      };
      return { preview: summary, token: approve({ kind, input }) };
    }
    if (kind === 'subscription') {
      const parsed = field(() => parseSubscription(body, wallet.address));
      const prior = await existing('subscription', parsed.input.reference, parsed.terms);
      const summary = {
        kind,
        ...parsed.input,
        from: wallet.address,
        repeat: repeat(prior),
        notes: [],
        ok: true,
      };
      return { preview: summary, token: approve({ kind, input: parsed.input }) };
    }
    const ref = field(() => reference(body.reference));
    const action = field(() => {
      if (!ACTIONS.includes(body.action as Action)) throw new Error('Unknown action');
      return body.action as Action;
    });
    const intent = await store.read('subscription', ref);
    if (!intent?.providerId) throw new OperationError(404, 'No such subscription');
    const s = await getSubscription(client, intent.providerId);
    const notes: string[] = [];
    if (action === 'activate' && s.status !== 'pending_activation')
      notes.push(`Schedule is ${s.status}, not pending activation.`);
    if (
      action === 'collect' &&
      (s.status !== 'active' || !s.nextDueAt || Date.parse(s.nextDueAt) > deps.now())
    )
      notes.push('Nothing is due yet.');
    if (action === 'cancel' && !['pending_activation', 'active', 'paused'].includes(s.status))
      notes.push(`Schedule is ${s.status} and cannot be cancelled from here.`);
    const summary = {
      kind,
      reference: ref,
      action,
      status: s.status,
      amount: s.amount,
      periodHours: s.periodHours,
      nextDueAt: s.nextDueAt,
      updatedAt: s.updatedAt,
      notes,
      ok: notes.length === 0,
    };
    return notes.length
      ? { preview: summary }
      : {
          preview: summary,
          token: approve({ kind, input: { reference: ref, action, updatedAt: s.updatedAt } }),
        };
  }

  async function run(approved: Approved) {
    const { client, wallet } = deps.sdp();
    if (approved.kind === 'transfer') {
      const input = approved.input;
      return store.exclusive('transfer', input.reference, async () => {
        const { prior, intent } = await begin('transfer', input.reference, { ...input }, input);
        if (prior?.status === 'accepted') return view(prior, { repeated: true });
        const available = formatUnits(await balance(client, wallet));
        const verdict = await review({ ...input, from: wallet.address, available });
        if (!verdict.ok) throw new OperationError(409, verdict.notes.join(' '));
        return view(
          await settle(intent, async () => {
            const sent = await sendPayment(client, wallet, input);
            return { status: 'accepted', providerId: sent.id, result: transferResult(sent) };
          }),
        );
      });
    }
    if (approved.kind === 'payout') {
      const input = approved.input;
      return store.exclusive('payout', input.reference, async () => {
        const { prior, intent } = await begin('payout', input.reference, { ...input }, input);
        if (prior?.status === 'accepted') return view(prior, { repeated: true });
        const rows =
          (prior?.input as unknown as Payout | undefined)?.recipients ?? input.recipients;
        return view(
          await settle(intent, async () => {
            const registered = [];
            for (const [i, row] of rows.entries())
              registered.push({
                ...(await registerRecipient(
                  client,
                  project(),
                  `${input.reference}-r${i + 1}`,
                  row.destination,
                )),
                reference: row.reference,
                amount: row.amount,
              });
            const plan = preparePayout(wallet, {
              reference: input.reference,
              recipients: registered,
            });
            const batch = await executePayout(client, plan);
            return {
              status: 'accepted',
              providerId: batch.id,
              result: {
                batchId: batch.id,
                batchStatus: batch.status,
                recipients: batch.recipients,
              },
            };
          }),
        );
      });
    }
    if (approved.kind === 'invoice') {
      const input = approved.input;
      return store.exclusive('invoice', input.reference, async () => {
        const { prior, intent } = await begin(
          'invoice',
          input.reference,
          { ...input },
          { reference: input.reference, amount: input.amount },
        );
        if (prior?.status === 'accepted') return view(prior, { repeated: true });
        const stored = intent.input as typeof input;
        let paymentUrl: string | null = null;
        const done = await settle(intent, async () => {
          const invoice = await createInvoice(client, wallet, stored);
          // The hosted link lets anyone pay this invoice, so it is shown once and never stored.
          paymentUrl = invoice.paymentUrl;
          return {
            status: 'accepted',
            providerId: invoice.id,
            result: {
              invoiceStatus: invoice.status,
              amount: invoice.amount,
              expiresAt: invoice.expiresAt,
            },
          };
        });
        return view(done, { paymentUrl });
      });
    }
    if (approved.kind === 'subscription') {
      const input = approved.input;
      return store.exclusive('subscription', input.reference, async () => {
        const { prior, intent } = await begin('subscription', input.reference, { ...input }, input);
        if (prior?.status === 'accepted') return view(prior, { repeated: true });
        return view(
          await settle(intent, async () => {
            const terms = prepareSubscription({
              reference: input.reference,
              recipient: await registerRecipient(
                client,
                project(),
                input.reference,
                input.destination,
              ),
              amount: input.amount,
              periodHours: input.periodHours,
            });
            const s = await createSubscription(client, wallet, terms);
            return { status: 'accepted', providerId: s.id, result: scheduleResult(s) };
          }),
        );
      });
    }
    const { reference: ref, action, updatedAt } = approved.input;
    return store.exclusive('subscription', ref, async () => {
      const intent = await store.read('subscription', ref);
      if (!intent?.providerId) throw new OperationError(404, 'No such subscription');
      const subscriptionId = intent.providerId;
      return view(
        await settle(intent, async () => {
          if (action === 'activate') {
            const s = await activateSubscription(
              client,
              subscriptionId,
              updatedAt,
              `${ref}-activate`,
            );
            return { status: 'accepted', result: { ...scheduleResult(s), lastAction: 'activate' } };
          }
          if (action === 'collect') {
            const due = await getSubscription(client, subscriptionId);
            const out = await collectSubscription(
              client,
              subscriptionId,
              updatedAt,
              `${ref}-c-${Date.parse(due.nextDueAt ?? '0')}`,
            );
            return {
              status: 'accepted',
              result: {
                ...scheduleResult(out.schedule),
                lastAction: 'collect',
                transfer: {
                  id: out.transfer.id,
                  status: out.transfer.status,
                  signature: out.transfer.signature,
                },
              },
            };
          }
          const out = await cancelSubscription(client, subscriptionId, `${ref}-cancel`);
          return {
            status: 'accepted',
            result: {
              ...scheduleResult(out.schedule),
              lastAction: 'cancel',
              tokenApproval: out.approval,
            },
          };
        }),
      );
    });
  }

  async function execute(body: Record<string, unknown>) {
    const token = typeof body.token === 'string' ? body.token : '';
    const approval = approvals.get(token);
    approvals.delete(token);
    if (!approval || approval.expires < deps.now())
      throw new OperationError(
        400,
        'This approval has expired or was already used. Preview again.',
      );
    return run(approval.approved);
  }

  async function status(kind: Kind, ref: string) {
    const { client } = deps.sdp();
    const intent = await store.read(kind, reference(ref));
    if (!intent) throw new OperationError(404, 'No such operation');
    if (!intent.providerId || intent.status === 'planned')
      return view(intent, {
        note: 'No provider record yet. Preview and approve again with the same reference.',
      });
    let result: Record<string, unknown>;
    let extra: Record<string, unknown> = {};
    if (kind === 'transfer') {
      const sent = await getTransfer(client, intent.providerId);
      result = transferResult(sent);
      const input = {
        destination: String(intent.input.destination),
        amount: String(intent.input.amount),
      };
      extra = {
        evidence: sent.signature ? await chainEvidence(sent.signature, input, deps.fetcher) : null,
      };
    } else if (kind === 'payout') {
      const batch = await getPayout(client, intent.providerId);
      result = { batchId: batch.id, batchStatus: batch.status, recipients: batch.recipients };
      const signatures = batch.transfers.flatMap((t) => (t.signature ? [t.signature] : []));
      extra = { explorers: signatures.map(explorer) };
    } else if (kind === 'invoice') {
      const { invoice, transfer } = await invoiceStatus(client, intent.providerId);
      result = {
        invoiceStatus: invoice.status,
        amount: invoice.amount,
        expiresAt: invoice.expiresAt,
        paidLate: invoice.paidLate,
      };
      if (transfer?.signature)
        extra = { explorers: [explorer(transfer.signature)], transferStatus: transfer.status };
    } else {
      const s = await getSubscription(client, intent.providerId);
      result = { ...scheduleResult(s), lastAction: intent.result?.lastAction ?? null };
    }
    const saved = await store.write({
      ...intent,
      status: 'accepted',
      failure: null,
      result,
      updatedAt: stamp(),
    });
    return view(saved, extra);
  }
  return {
    preview,
    execute,
    status,
    intents: () => store.list(50),
    transfers: async (limit: number) =>
      (await store.list(100))
        .filter((i) => i.kind === 'transfer')
        .slice(0, limit)
        .map((i) => view(i)),
    randomRef: () => randomBytes(3).toString('hex'),
  };
}

function scheduleResult(s: Awaited<ReturnType<typeof getSubscription>>) {
  return {
    scheduleStatus: s.status,
    amount: s.amount,
    periodHours: s.periodHours,
    updatedAt: s.updatedAt,
    nextDueAt: s.nextDueAt,
    destination: s.recipient.destination,
    tokenApproval: s.tokenApproval,
    pausedReason: s.pausedReason,
  };
}

function transferResult(t: Awaited<ReturnType<typeof getTransfer>>) {
  return { transferStatus: t.status, signature: t.signature, error: t.error };
}

// The approval workspace lists transfers, so they carry the fields it renders.
function transferRow(intent: Intent) {
  const result = intent.result ?? {};
  const status = typeof result.transferStatus === 'string' ? result.transferStatus : null;
  const signature = typeof result.signature === 'string' ? result.signature : null;
  return {
    destination: intent.input.destination,
    amount: intent.input.amount,
    progress:
      status === 'confirmed' || status === 'finalized'
        ? 'done'
        : status === 'failed'
          ? 'failed'
          : intent.status === 'accepted'
            ? 'pending'
            : 'unknown',
    label:
      intent.status === 'accepted' && status
        ? status
        : intent.status === 'error'
          ? 'not confirmed'
          : 'no answer recorded',
    signature,
    explorer: signature ? explorer(signature) : null,
    note: (typeof result.error === 'string' ? result.error : null) ?? intent.failure,
  };
}
