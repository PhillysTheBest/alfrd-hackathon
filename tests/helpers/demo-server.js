// An in-memory stand-in for the kit's server routes, so this template runs with no key and no
// network. It answers with the same shapes as examples/alfrd-kit, and a test checks
// that. It moves nothing: every "payment" is a record in this page's memory.
const WALLET = 'So11111111111111111111111111111111111111112';
const AVAILABLE = 25_000_000n;
const DEMO_MAX = 100_000_000n;
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const REFERENCE = /^[A-Za-z0-9_-]{1,100}$/;

class Refusal extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const refuse = (message, status = 400) => {
  throw new Refusal(status, message);
};

const units = (value) => {
  if (typeof value !== 'string' || !/^\d{1,9}(\.\d{1,6})?$/.test(value))
    refuse('Amount: use a decimal string such as "0.50"');
  const [whole, fraction = ''] = value.split('.');
  const n = BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0'));
  if (n <= 0n || n > DEMO_MAX) refuse('Amount: use more than 0 and at most 100 test USDC');
  return n;
};
const format = (n) => `${n / 1_000_000n}.${String(n % 1_000_000n).padStart(6, '0')}`;
const reference = (value, label = 'Reference') => {
  if (typeof value !== 'string' || !REFERENCE.test(value))
    refuse(`${label}: use 1-100 letters, numbers, - or _`);
  return value;
};
const destination = (value) => {
  if (typeof value !== 'string' || !ADDRESS.test(value)) refuse('Recipient: not a Solana address');
  if (value === WALLET) refuse('Choose a different recipient');
  return value;
};

export function createDemoServer({ now = Date.now, newToken = () => crypto.randomUUID() } = {}) {
  const intents = new Map();
  const approvals = new Map();
  const imported = [];
  let counter = 0;
  const stamp = () => new Date(now()).toISOString();
  const key = (kind, ref) => `${kind}:${ref.toLowerCase()}`;

  function approve(approved) {
    const token = newToken();
    approvals.set(token, { approved, expires: now() + 300_000 });
    return token;
  }
  function prior(kind, ref, terms) {
    const found = intents.get(key(kind, ref));
    if (found && found.terms !== JSON.stringify(terms))
      refuse('That reference already belongs to different terms. Choose a new reference.', 409);
    return found ?? null;
  }
  const view = (i, extra = {}) => ({
    kind: i.kind,
    reference: i.reference,
    status: i.status,
    providerId: i.providerId,
    failure: null,
    updatedAt: i.updatedAt,
    detail: i.detail,
    ...extra,
  });
  const save = (kind, ref, terms, providerId, detail) => {
    const i = {
      kind,
      reference: ref,
      terms: JSON.stringify(terms),
      status: 'accepted',
      providerId,
      detail,
      updatedAt: stamp(),
    };
    intents.set(key(kind, ref), i);
    return i;
  };
  const schedule = (i, patch = {}) => {
    const { transfer: _transfer, ...detail } = i.detail;
    i.detail = { ...detail, ...patch };
    i.updatedAt = new Date(now() + ++counter).toISOString();
    i.detail.updatedAt = i.updatedAt;
    return i;
  };

  function previewPayout(body) {
    const rows = body.recipients;
    if (!Array.isArray(rows) || rows.length < 1 || rows.length > 10) refuse('Add 1-10 recipients');
    let total = 0n;
    const seen = new Set();
    const recipients = rows.map((row, i) => {
      const r = {
        reference: reference(row.reference, `Recipient ${i + 1} reference`),
        destination: destination(row.destination),
        amount: format(units(row.amount)),
      };
      if (seen.has(r.destination) || seen.has(r.reference))
        refuse(`Recipient ${i + 1} duplicates another row`);
      seen.add(r.destination);
      seen.add(r.reference);
      total += units(r.amount);
      return r;
    });
    if (total > DEMO_MAX) refuse('Batch exceeds 100 test USDC');
    const input = { reference: reference(body.reference), recipients };
    const found = prior('payout', input.reference, input);
    const notes = total > AVAILABLE ? ['The wallet does not hold enough test USDC.'] : [];
    const summary = {
      kind: 'payout',
      ...input,
      total: format(total),
      from: WALLET,
      available: format(AVAILABLE),
      repeat: found?.status ?? null,
      notes,
      ok: !notes.length,
    };
    return notes.length
      ? { preview: summary }
      : { preview: summary, token: approve({ kind: 'payout', input }) };
  }
  function previewInvoice(body) {
    const minutes = body.minutes;
    if (!Number.isInteger(minutes) || minutes < 15 || minutes > 1440)
      refuse('Expiry: choose 15 to 1440 minutes');
    const terms = { reference: reference(body.reference), amount: format(units(body.amount)) };
    const found = prior('invoice', terms.reference, terms);
    const input = found
      ? found.input
      : { ...terms, expiresAt: new Date(now() + minutes * 60_000).toISOString() };
    const summary = {
      kind: 'invoice',
      ...input,
      to: WALLET,
      repeat: found?.status ?? null,
      notes: [],
      ok: true,
    };
    return { preview: summary, token: approve({ kind: 'invoice', input, terms }) };
  }
  function previewSubscription(body) {
    const hours = body.periodHours;
    if (!Number.isInteger(hours) || hours < 1 || hours > 8760)
      refuse('Period: choose whole hours up to a year');
    const input = {
      reference: reference(body.reference),
      destination: destination(body.destination),
      amount: format(units(body.amount)),
      periodHours: hours,
    };
    const found = prior('subscription', input.reference, input);
    const summary = {
      kind: 'subscription',
      ...input,
      from: WALLET,
      repeat: found?.status ?? null,
      notes: [],
      ok: true,
    };
    return { preview: summary, token: approve({ kind: 'subscription', input }) };
  }
  function previewAction(body) {
    const ref = reference(body.reference);
    const action = body.action;
    if (!['activate', 'collect', 'cancel'].includes(action)) refuse('Unknown action');
    const i = intents.get(key('subscription', ref));
    if (!i) refuse('No such subscription', 404);
    const s = i.detail.scheduleStatus;
    const notes = [];
    if (action === 'activate' && s !== 'pending_activation')
      notes.push(`Schedule is ${s}, not pending activation.`);
    if (
      action === 'collect' &&
      (s !== 'active' || !i.detail.nextDueAt || Date.parse(i.detail.nextDueAt) > now())
    )
      notes.push('Nothing is due yet.');
    if (action === 'cancel' && !['pending_activation', 'active', 'paused'].includes(s))
      notes.push(`Schedule is ${s} and cannot be cancelled from here.`);
    const summary = {
      kind: 'action',
      reference: ref,
      action,
      status: s,
      amount: i.detail.amount,
      periodHours: i.detail.periodHours,
      nextDueAt: i.detail.nextDueAt,
      updatedAt: i.updatedAt,
      notes,
      ok: !notes.length,
    };
    return notes.length
      ? { preview: summary }
      : {
          preview: summary,
          token: approve({
            kind: 'action',
            input: { reference: ref, action, updatedAt: i.updatedAt },
          }),
        };
  }

  function run({ kind, input, terms }) {
    if (kind === 'payout') {
      const found = prior('payout', input.reference, input);
      if (found) return view(found, { repeated: true });
      const recipients = input.recipients.map((r, n) => ({
        ...r,
        id: `rcp_demo_${n + 1}`,
        accountId: `acct_demo_${n + 1}`,
        transferId: null,
        status: 'processing',
        error: null,
      }));
      return view(
        save('payout', input.reference, input, `batch_demo_${++counter}`, {
          batchId: `batch_demo_${counter}`,
          batchStatus: 'processing',
          recipients,
        }),
      );
    }
    if (kind === 'invoice') {
      const found = prior('invoice', input.reference, terms);
      if (found) return view(found, { repeated: true });
      const i = save('invoice', input.reference, terms, `inv_demo_${++counter}`, {
        invoiceStatus: 'awaiting_payment',
        amount: input.amount,
        expiresAt: input.expiresAt,
      });
      i.input = input;
      // The payer link lets anyone pay, so it is returned once and never kept.
      return view(i, { paymentUrl: `https://demo.invalid/pay/${newToken()}` });
    }
    if (kind === 'subscription') {
      const found = prior('subscription', input.reference, input);
      if (found) return view(found, { repeated: true });
      const i = save('subscription', input.reference, input, `sub_demo_${++counter}`, {
        scheduleStatus: 'pending_activation',
        amount: input.amount,
        periodHours: input.periodHours,
        updatedAt: stamp(),
        nextDueAt: null,
        destination: input.destination,
        tokenApproval: null,
        pausedReason: null,
      });
      return view(schedule(i));
    }
    const i = intents.get(key('subscription', input.reference));
    if (!i) refuse('No such subscription', 404);
    if (i.updatedAt !== input.updatedAt)
      refuse('The schedule changed after you reviewed it. Preview again.', 409);
    if (input.action === 'activate')
      schedule(i, { scheduleStatus: 'active', nextDueAt: stamp(), lastAction: 'activate' });
    if (input.action === 'collect')
      schedule(i, {
        lastAction: 'collect',
        nextDueAt: new Date(now() + i.detail.periodHours * 3_600_000).toISOString(),
        transfer: { id: `xfr_demo_${++counter}`, status: 'processing', signature: null },
      });
    if (input.action === 'cancel')
      schedule(i, {
        scheduleStatus: 'canceled',
        nextDueAt: null,
        lastAction: 'cancel',
        tokenApproval: 'revoked',
      });
    return view(i);
  }

  function status(kind, ref) {
    const i = intents.get(key(kind, reference(ref)));
    if (!i) refuse('No such operation', 404);
    if (kind === 'payout') {
      // A recipient reference containing "fail" shows what a partial failure looks like.
      const recipients = i.detail.recipients.map((r) =>
        r.reference.includes('fail')
          ? { ...r, status: 'failed', error: 'Transfer rejected' }
          : { ...r, status: 'confirmed' },
      );
      const failed = recipients.some((r) => r.status === 'failed');
      i.detail = {
        ...i.detail,
        batchStatus: failed ? 'partially_failed' : 'confirmed',
        recipients,
      };
      return view(i, { explorers: [] });
    }
    if (kind === 'invoice') {
      i.detail = { ...i.detail, paidLate: false };
      return view(i);
    }
    const { transfer: _transfer, ...detail } = i.detail;
    i.detail = { ...detail, lastAction: detail.lastAction ?? null };
    return view(i);
  }

  const GET = [
    [
      /^\/api\/readiness$/,
      () => ({
        state: 'ready',
        summary: 'Demo mode: nothing is sent',
        checks: [],
        visibleWallets: [],
        commands: [],
        restartRequired: false,
        network: 'devnet',
        wallet: { address: WALLET, usdc: format(AVAILABLE) },
      }),
    ],
    [
      /^\/api\/intents$/,
      () => ({
        intents: [...intents.values()]
          .map(({ kind, reference, status, providerId, detail, updatedAt }) => ({
            kind,
            reference,
            status,
            providerId,
            result: detail,
            failure: null,
            updatedAt,
          }))
          .reverse(),
      }),
    ],
    [/^\/api\/imported-evidence$/, () => ({ imported })],
    [/^\/api\/seller-receipts$/, () => ({ receipts: [] })],
    [
      /^\/api\/(payouts|invoices|subscriptions)\/([A-Za-z0-9_-]+)$/,
      (m) =>
        status(
          { payouts: 'payout', invoices: 'invoice', subscriptions: 'subscription' }[m[1]],
          m[2],
        ),
    ],
  ];
  const POST = [
    [/^\/api\/payouts\/preview$/, (_, body) => previewPayout(body)],
    [/^\/api\/invoices\/preview$/, (_, body) => previewInvoice(body)],
    [/^\/api\/subscriptions\/preview$/, (_, body) => previewSubscription(body)],
    [/^\/api\/subscription-actions\/preview$/, (_, body) => previewAction(body)],
    [
      /^\/api\/ops\/execute$/,
      (_, body) => {
        const approval = approvals.get(body.token);
        approvals.delete(body.token);
        if (!approval || approval.expires < now())
          refuse('This approval has expired or was already used. Preview again.');
        return run(approval.approved);
      },
    ],
    [
      /^\/api\/evidence\/import$/,
      (_, body) => {
        const description =
          typeof body.description === 'string'
            ? body.description.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim()
            : '';
        if (!description) refuse('Describe what the agent bought');
        if (typeof body.amount !== 'string' || !/^\d{1,10}(\.\d{1,6})?$/.test(body.amount))
          refuse('Amount: use a decimal string');
        if (
          typeof body.observedAt !== 'string' ||
          !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/.test(
            body.observedAt,
          ) ||
          !Number.isFinite(Date.parse(body.observedAt))
        )
          refuse('Expected ISO timestamp');
        const entry = {
          description: description.slice(0, 200),
          amount: body.amount,
          signature: body.signature || null,
          observedAt: body.observedAt,
          verified: false,
          provenance:
            'pay.sh sandbox (hosted Surfpool, separate from SDP devnet); pasted by the operator, not checked',
        };
        imported.unshift(entry);
        if (imported.length > 20) imported.length = 20;
        return { imported: entry };
      },
    ],
  ];

  return {
    handle(method, path, body = {}) {
      try {
        for (const [pattern, handler] of method === 'GET' ? GET : POST) {
          const match = pattern.exec(path);
          if (match) return { status: 200, body: handler(match, body) };
        }
        return { status: 404, body: { error: 'Not found' } };
      } catch (e) {
        if (e instanceof Refusal) return { status: e.status, body: { error: e.message } };
        throw e;
      }
    },
  };
}

// Routes the page's /api/ calls to the in-memory server. Everything else is left alone.
export function installDemo() {
  const server = createDemoServer();
  const real = globalThis.fetch.bind(globalThis);
  globalThis.fetch = async (url, init = {}) => {
    const path = String(url);
    if (!path.startsWith('/api/')) return real(url, init);
    const { status, body } = server.handle(
      init.method ?? 'GET',
      path,
      init.body ? JSON.parse(init.body) : {},
    );
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  };
}
