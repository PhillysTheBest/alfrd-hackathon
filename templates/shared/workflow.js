import { api, el, hideSlip, showSlip } from './kit.js';

const STATUS_PATH = {
  payout: '/api/payouts/',
  invoice: '/api/invoices/',
  subscription: '/api/subscriptions/',
};
const UNRESOLVED = ['unknown', 'submitted', 'planned'];

function validRecovery(record) {
  return (
    record &&
    Object.hasOwn(STATUS_PATH, record.kind) &&
    typeof record.reference === 'string' &&
    /^[A-Za-z0-9_-]{1,100}$/.test(record.reference) &&
    (record.action === undefined ||
      (record.kind === 'subscription' && ['activate', 'collect', 'cancel'].includes(record.action)))
  );
}

// A provider record establishes acceptance, not settlement or attribution.
// A recovered collection has no action-specific receipt in the status route.
function established(view, original, direct) {
  if (
    view.kind !== original.kind ||
    view.reference?.toLowerCase() !== original.reference.toLowerCase() ||
    view.status !== 'accepted' ||
    !view.providerId
  )
    return false;
  if (!original.action || direct) return true;
  if (original.action === 'activate') return view.detail?.scheduleStatus === 'active';
  if (original.action === 'cancel') return view.detail?.scheduleStatus === 'canceled';
  return false;
}

export function workflow({ slip, say, scope, render, onLock = () => {} }) {
  const storageKey = 'alfrd:pending:' + scope;
  const recovery = el('section', { class: 'recovery', hidden: '' });
  let pending = null;
  let generation = 0;
  let busy = false;
  let storageFailed = false;

  function load() {
    try {
      const record = JSON.parse(localStorage.getItem(storageKey) || 'null');
      if (record !== null && !validRecovery(record)) throw new Error('Invalid recovery record');
      pending = record;
    } catch {
      storageFailed = true;
      say('error', 'Cannot recover the original reference. Live execution is disabled.');
    }
  }

  function persist(record) {
    try {
      if (record) localStorage.setItem(storageKey, JSON.stringify(record));
      else localStorage.removeItem(storageKey);
    } catch {
      storageFailed = true;
      throw new Error('Cannot safely save recovery state. Stop and check the original operation.');
    }
    pending = record;
  }

  function locked() {
    return busy || pending !== null || storageFailed;
  }

  function invalidate() {
    generation++;
    hideSlip(slip);
  }

  function sync() {
    recovery.hidden = pending === null;
    recovery.replaceChildren();
    if (pending) {
      const button = el(
        'button',
        { type: 'button', onclick: () => check() },
        'Check original operation',
      );
      button.disabled = busy;
      recovery.append(
        el('strong', {}, 'Original operation: ' + pending.reference),
        el('p', {}, 'Do not replace this operation while its outcome is unknown.'),
        button,
      );
      if (pending.action === 'collect')
        recovery.append(
          el(
            'p',
            { class: 'aside' },
            'Schedule status alone cannot establish which collection occurred. Reconcile with the operator before sending again.',
          ),
        );
    }
    onLock(locked());
  }

  async function check(kind, reference) {
    if (busy) return;
    load();
    const original = pending || { kind, reference };
    if (!validRecovery(original)) {
      say('error', 'Enter the original operation reference.');
      return;
    }
    invalidate();
    busy = true;
    sync();
    try {
      const view = await api(STATUS_PATH[original.kind] + encodeURIComponent(original.reference));
      render(view, false);
      if (pending && established(view, original, false)) persist(null);
      else if (!pending && UNRESOLVED.includes(view.status)) persist(original);
      if (pending) say('error', 'Outcome is not established. Keep the original reference.');
      else say('ok', 'Original operation status retrieved. Acceptance is not proof of payment.');
    } catch (error) {
      say('error', error.message, {
        advice: error.advice,
        outcomeUnknown: pending !== null || error.outcomeUnknown,
      });
    } finally {
      busy = false;
      sync();
    }
  }

  async function execute(token, original, ticket) {
    if (ticket !== generation || locked()) return;
    load();
    if (locked()) {
      invalidate();
      sync();
      return;
    }
    invalidate();
    busy = true;
    sync();
    try {
      // Persist the reference before executing, never its token or payer link.
      persist(original);
      const view = await api('/api/ops/execute', { token });
      render(view, true);
      if (established(view, original, true)) persist(null);
      say(
        pending ? 'error' : 'ok',
        pending
          ? 'Outcome is not established. Check the original reference.'
          : view.repeated
            ? 'Existing operation returned. Nothing created again.'
            : 'Provider accepted the operation. Check its status.',
        { outcomeUnknown: pending !== null },
      );
    } catch (error) {
      say('error', error.message, {
        advice: error.advice,
        outcomeUnknown: pending !== null || error.outcomeUnknown,
      });
    } finally {
      busy = false;
      sync();
    }
  }

  async function preview(path, input, describe, approveLabel) {
    if (busy) return;
    load();
    if (locked()) {
      invalidate();
      sync();
      return;
    }
    invalidate();
    const ticket = generation;
    say();
    try {
      const { preview: p, token } = await api(path, input);
      if (ticket !== generation || locked()) return;
      const original = {
        kind: p.kind === 'action' ? 'subscription' : p.kind,
        reference: p.reference,
        ...(p.kind === 'action'
          ? { action: p.action, version: p.updatedAt, nextDueAt: p.nextDueAt }
          : {}),
      };
      if (!validRecovery(original)) throw new Error('Invalid operation preview');
      if (p.repeat) {
        if (UNRESOLVED.includes(p.repeat)) {
          persist(original);
          sync();
        }
        showSlip(slip, {
          title: 'Original operation already exists',
          rows: describe(p),
          notes: [...(p.notes || []), 'Check the original reference before taking further action.'],
        });
        slip.append(
          el(
            'button',
            { type: 'button', onclick: () => check(original.kind, original.reference) },
            'Check original operation',
          ),
        );
        return;
      }
      showSlip(slip, {
        rows: describe(p),
        notes: p.notes,
        token: p.ok === true ? token : undefined,
        approveLabel,
        onApprove: (approved) => execute(approved, original, ticket),
      });
    } catch (error) {
      if (ticket === generation) {
        say('error', error.message, error);
        sync();
      }
    }
  }

  load();
  return {
    invalidate,
    locked,
    recovery,
    preview,
    check,
    refresh: sync,
    get pending() {
      return pending;
    },
  };
}

export function decimalUnits(value) {
  if (typeof value !== 'string' || !/^\d{1,9}(\.\d{1,6})?$/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0'));
}

export function decimalAmount(units) {
  return String(units / 1_000_000n) + '.' + String(units % 1_000_000n).padStart(6, '0');
}

// Expose provider transaction references without treating them as independent proof.
export function explorerReferences(view) {
  const links = (view.explorers || []).filter(
    (url) =>
      typeof url === 'string' &&
      /^https:\/\/explorer\.solana\.com\/tx\/[1-9A-HJ-NP-Za-km-z]+\?cluster=devnet$/.test(url),
  );
  if (!links.length) return '';
  return el(
    'div',
    { class: 'evidence-links' },
    el('strong', {}, 'Provider-supplied transaction references'),
    el(
      'ul',
      {},
      ...links.map((href, index) =>
        el(
          'li',
          {},
          el(
            'a',
            { href, rel: 'noreferrer', target: '_blank' },
            'Inspect transaction ' + (index + 1),
          ),
        ),
      ),
    ),
    el('p', { class: 'aside' }, 'Inspect separately. These links do not establish attribution.'),
  );
}
