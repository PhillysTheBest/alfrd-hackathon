import {
  $,
  api,
  applyReadiness,
  el,
  hideSlip,
  money,
  say as sayIn,
  short,
  showSlip,
} from '/lib.js';

const form = $('send');
const slip = $('slip');
const notice = $('notice');
const say = (kind, message, details) => sayIn(notice, kind, message, details);
let operations = [];
const tracking = new Set();
const workflowSteps = [...document.querySelectorAll('.steps li')];

function setWorkflow(step) {
  workflowSteps.forEach((item, index) => item.classList.toggle('active', index === step));
}

function nextReference(reference) {
  return /\d+$/.test(reference)
    ? reference.replace(/\d+$/, (n) => String(Number(n) + 1).padStart(n.length, '0'))
    : `${reference}-2`;
}

const TRANSFER_WORDS = {
  pending: 'Pending',
  processing: 'Processing',
  confirmed: 'Confirmed by SDP',
  finalized: 'Finalized by SDP',
  failed: 'Failed',
  'not confirmed': 'Not sent',
  'no answer recorded': 'Outcome unknown',
};

function renderOperations() {
  const rows = operations.map((op) => {
    const status = el(
      'td',
      {},
      el(
        'span',
        { class: 'status', 'data-progress': op.progress },
        TRANSFER_WORDS[op.label] ?? op.label,
      ),
    );
    if (op.note) status.append(el('div', { class: 'aside' }, op.note));
    const actions = el('td');
    if (op.explorer)
      actions.append(
        el('a', { href: op.explorer, target: '_blank', rel: 'noopener noreferrer' }, 'Explorer ↗'),
      );
    if (op.progress === 'unknown')
      status.append(
        el(
          'div',
          { class: 'aside' },
          'Check the SDP dashboard. To retry, check this same reference again.',
        ),
      );
    if (op.progress === 'pending')
      actions.append(
        ' ',
        el(
          'button',
          { class: 'link', type: 'button', onclick: () => track(op.reference) },
          'Check',
        ),
      );
    return el(
      'tr',
      {},
      el('td', { class: 'mono' }, op.reference),
      el('td', { class: 'mono', title: op.destination }, short(op.destination)),
      el('td', { class: 'num' }, money(op.amount)),
      status,
      actions,
    );
  });
  $('ops').replaceChildren(
    ...(rows.length
      ? rows
      : [el('tr', {}, el('td', { class: 'empty', colspan: '5' }, 'No payments yet.'))]),
  );
}

function renderWallet(wallet) {
  $('address').textContent = wallet.address;
  $('balance').textContent = money(wallet.usdc);
}
function upsert(operation) {
  operations = [operation, ...operations.filter((op) => op.reference !== operation.reference)];
  renderOperations();
}

function setControlsEnabled(enabled) {
  for (const control of form.querySelectorAll('input, button')) control.disabled = !enabled;
}

async function load() {
  const readiness = await applyReadiness($('readiness'));
  const ready = readiness?.state === 'ready';
  $('ready-state').textContent = ready ? 'Ready' : 'Needs setup';
  setControlsEnabled(ready);
  if (!ready) {
    $('address').textContent = 'Not available';
    $('balance').textContent = '—';
    $('ops').replaceChildren(
      el(
        'tr',
        {},
        el(
          'td',
          { class: 'empty', colspan: '5' },
          'Payments are unavailable until setup is complete.',
        ),
      ),
    );
    return;
  }
  try {
    const state = await api('/api/state');
    renderWallet(state.wallet);
    operations = state.operations;
    renderOperations();
  } catch (e) {
    say('error', e.message, e);
  }
}

async function track(reference) {
  if (tracking.has(reference)) return;
  tracking.add(reference);
  setWorkflow(3);
  try {
    for (let attempt = 0; attempt < 24; attempt++) {
      const operation = await api(`/api/transfers/${encodeURIComponent(reference)}`);
      upsert(operation);
      if (operation.progress === 'done') {
        say(
          'ok',
          `${reference} is ${operation.label === 'finalized' ? 'finalized' : 'confirmed'} by SDP.`,
        );
        break;
      }
      if (operation.progress === 'failed') {
        say('error', `${reference} failed.`, { advice: operation.note });
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
  } catch (e) {
    say('error', e.message, e);
  } finally {
    tracking.delete(reference);
    load();
  }
}

function openSlip(preview, token) {
  showSlip(slip, {
    title: token ? 'Ready to send' : 'Not sent',
    rows: [
      ['Reference', preview.reference],
      ['From', preview.from],
      ['To', preview.destination],
      ['Amount', `${money(preview.amount)} USDC`],
      ['Wallet holds', `${money(preview.available)} USDC`],
      ['Network', 'Solana devnet'],
    ],
    notes: preview.notes,
    repeat: preview.repeat ? 'sent before' : null,
    token,
    onApprove: (value) => approveSend(value),
  });
  setWorkflow(1);
}
function closeSlip(resetWorkflow = true) {
  if (resetWorkflow) setWorkflow(0);
  hideSlip(slip);
}

async function approveSend(token) {
  setWorkflow(2);
  try {
    const operation = await api('/api/ops/execute', { token });
    closeSlip(false);
    setWorkflow(3);
    say('ok', `Sent ${operation.reference} to SDP. Watching for confirmation.`);
    form.reference.value = nextReference(operation.reference);
    upsert(operation);
    track(operation.reference);
  } catch (e) {
    closeSlip(false);
    setWorkflow(e.outcomeUnknown ? 3 : 0);
    say('error', e.message, e);
    load();
  }
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = $('check');
  button.disabled = true;
  closeSlip();
  say();
  try {
    const { preview, token } = await api('/api/transfers/preview', {
      reference: form.reference.value.trim(),
      destination: form.destination.value.trim(),
      amount: form.amount.value.trim(),
    });
    openSlip(preview, token);
  } catch (e) {
    setWorkflow(0);
    say('error', e.message, e);
  } finally {
    button.disabled = false;
  }
});
// An approval covers the exact values previewed, so any edit withdraws it.
form.addEventListener('input', () => closeSlip());

load();
