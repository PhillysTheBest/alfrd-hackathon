import { el, money, statusBadge } from '../shared/kit.js';
import { decimalAmount, decimalUnits, explorerReferences, workflow } from '../shared/workflow.js';

export function mount(root, { say, slip, ready, wallet }) {
  const result = el('section', { class: 'result', hidden: '' });
  const reference = el('input', { value: 'run-001', autocomplete: 'off' });
  const rows = el('tbody');
  const count = el('output', { 'aria-live': 'polite' }, '0 / 10');
  const total = el('output', { class: 'total', 'aria-live': 'polite' }, '0.00 USDC');
  const add = el('button', { type: 'button' }, 'Add contractor');
  const review = el('button', { type: 'submit', class: 'primary' }, 'Review payout');
  const trackRef = el('input', { autocomplete: 'off' });
  let rowCounter = 0;

  const form = el(
    'form',
    { class: 'ledger', novalidate: '' },
    el('div', { class: 'ledger-head' }, el('h2', {}, 'Contractors'), add),
    el('label', { class: 'run-reference' }, 'Run reference', reference),
    el(
      'div',
      { class: 'table-wrap', tabindex: '0', 'aria-label': 'Recipient table' },
      el(
        'table',
        {},
        el(
          'thead',
          {},
          el(
            'tr',
            {},
            ...['Contractor', 'Solana address', 'Amount (USDC)', ''].map((v) =>
              el('th', { scope: 'col' }, v),
            ),
          ),
        ),
        rows,
      ),
    ),
    el('div', { class: 'actions' }, review),
  );

  function readRows() {
    return [...rows.children].map((row) => {
      const [ref, destination, amount] = row.querySelectorAll('input');
      return {
        reference: ref.value.trim(),
        destination: destination.value.trim(),
        amount: amount.value.trim(),
      };
    });
  }

  function update() {
    const values = readRows().map((r) => decimalUnits(r.amount));
    total.textContent = values.some((v) => v === null || v <= 0n)
      ? 'Check amounts'
      : money(decimalAmount(values.reduce((sum, v) => sum + v, 0n))) + ' USDC';
    count.textContent = rows.children.length + ' / 10';
    add.disabled = flow.locked() || rows.children.length >= 10;
    for (const row of rows.children)
      row.querySelector('button').disabled = flow.locked() || rows.children.length <= 1;
  }

  function row() {
    const n = ++rowCounter;
    const input = (label, value, props = {}) =>
      el('input', { 'aria-label': label + ' ' + n, value, autocomplete: 'off', ...props });
    const tr = el(
      'tr',
      {},
      el('td', {}, input('Recipient reference', 'recipient-' + n, { placeholder: 'Name or ID' })),
      el('td', {}, input('Recipient address', '', { placeholder: 'Solana wallet address' })),
      el('td', {}, input('Amount', '0.10', { inputmode: 'decimal' })),
      el(
        'td',
        {},
        el(
          'button',
          {
            type: 'button',
            'aria-label': 'Remove recipient ' + n,
            onclick: () => {
              if (flow.locked() || rows.children.length <= 1) return;
              tr.remove();
              flow.invalidate();
              update();
            },
          },
          'Remove',
        ),
      ),
    );
    rows.append(tr);
  }

  function render(view) {
    trackRef.value = view.reference;
    const recipients = view.detail?.recipients || [];
    const failed = recipients.filter((r) => r.status === 'failed').length;
    const confirmed = recipients.filter((r) => r.status === 'confirmed').length;
    result.hidden = false;
    result.replaceChildren(
      el('h2', {}, 'Run ' + view.reference),
      el('p', {}, 'Operation: ', statusBadge('intent', view.status)),
      el('p', { class: 'mono' }, 'Provider ID: ' + (view.providerId || 'Not assigned')),
      el(
        'p',
        {},
        'Provider batch: ',
        view.detail?.batchStatus ? statusBadge('payout', view.detail.batchStatus) : 'Unknown',
      ),
      el(
        'ul',
        { class: 'outcomes' },
        ...recipients.map((r) =>
          el(
            'li',
            {},
            el('span', {}, r.reference + ' · ' + money(r.amount) + ' USDC'),
            statusBadge('payout', r.status),
            el('small', { class: 'mono' }, r.destination + (r.error ? ' · ' + r.error : '')),
            el('small', { class: 'mono' }, 'Transfer ID: ' + (r.transferId || 'Not assigned')),
          ),
        ),
      ),
      el('p', { class: 'aside' }, 'On-chain success: not independently verified.'),
      el('p', { class: 'aside' }, 'Payment attribution: not established by provider status.'),
      explorerReferences(view),
    );
    if (view.failure) result.append(el('p', { class: 'build-note' }, view.failure));
    if (failed)
      result.append(
        el(
          'p',
          { class: 'build-note' },
          (confirmed ? 'Partial success: ' : '') +
            failed +
            ' recipient(s) failed. Do not rerun the batch. Check the original reference and investigate each failed recipient.',
        ),
      );
  }

  const flow = workflow({
    slip,
    say,
    scope: 'payouts',
    render,
    onLock: (locked) => {
      for (const input of form.querySelectorAll('input, button')) input.disabled = locked;
      review.disabled = locked || !ready;
      update();
    },
  });

  for (let i = 0; i < 3; i++) row();
  add.addEventListener('click', () => {
    if (rows.children.length >= 10 || flow.locked()) return;
    row();
    flow.invalidate();
    update();
  });
  form.addEventListener('input', () => {
    flow.invalidate();
    update();
  });
  trackRef.addEventListener('input', flow.invalidate);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!ready) return;
    await flow.preview(
      '/api/payouts/preview',
      { reference: reference.value.trim(), recipients: readRows() },
      (p) => [
        ['Run', p.reference],
        ['Source', p.from],
        ...p.recipients.map((r) => [
          r.reference,
          r.destination + ' · ' + money(r.amount) + ' USDC',
        ]),
        ['Total', money(p.total) + ' USDC'],
        ['Wallet holds', money(p.available) + ' USDC'],
      ],
      'Approve batch',
    );
  });

  root.replaceChildren(
    el(
      'div',
      { class: 'payout-workspace' },
      el('div', {}, form, result),
      el(
        'aside',
        { class: 'run-panel' },
        el(
          'section',
          { class: 'summary' },
          el('p', { class: 'eyebrow' }, 'Batch total'),
          total,
          el('p', {}, 'Recipients ', count),
          el('p', { class: 'aside' }, 'Source wallet'),
          el('p', { class: 'mono' }, wallet?.address || 'Not configured'),
          el(
            'p',
            { class: 'aside' },
            'Available: ' + (wallet?.usdc ? money(wallet.usdc) + ' USDC' : 'Unknown'),
          ),
          el(
            'p',
            { class: 'aside' },
            'Balance at readiness check. Review uses a fresh server preview.',
          ),
        ),
        slip,
        flow.recovery,
        el(
          'section',
          { class: 'card stack' },
          el('h2', {}, 'Track original run'),
          el('label', {}, 'Original reference', trackRef),
          el(
            'button',
            { type: 'button', onclick: () => flow.check('payout', trackRef.value.trim()) },
            'Check status',
          ),
        ),
      ),
    ),
  );
  flow.refresh();
}
