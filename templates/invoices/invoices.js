import { copyButton, el, money, statusBadge } from '../shared/kit.js';
import { explorerReferences, workflow } from '../shared/workflow.js';

export function mount(root, { say, slip, ready }) {
  const field = (name, label, props = {}) =>
    el('label', {}, label, el('input', { name, autocomplete: 'off', ...props }));
  const invoice = el(
    'form',
    { class: 'card stack', novalidate: '' },
    el('h2', {}, 'New invoice'),
    field('reference', 'Reference', { value: 'inv-001' }),
    field('amount', 'Amount (test USDC)', { value: '0.75', inputmode: 'decimal' }),
    field('minutes', 'Expires in minutes', { value: '60', inputmode: 'numeric' }),
    el('button', { type: 'submit', class: 'primary' }, 'Review invoice'),
  );
  const schedule = el(
    'form',
    { class: 'card stack', novalidate: '' },
    el('h2', {}, 'New standing order'),
    field('reference', 'Reference', { value: 'sub-001' }),
    field('destination', 'Recipient address', { placeholder: 'Solana wallet address' }),
    field('amount', 'Amount (test USDC)', { value: '0.10', inputmode: 'decimal' }),
    field('periodHours', 'Period in hours', { value: '24', inputmode: 'numeric' }),
    el('button', { type: 'submit', class: 'primary' }, 'Review standing order'),
  );
  const payer = el(
    'section',
    { class: 'invoice-paper', 'aria-live': 'polite' },
    el('h2', {}, 'Payer view'),
    el('p', {}, 'Prepare an invoice to see its terms.'),
  );
  const timeline = el(
    'section',
    { class: 'timeline-panel', 'aria-live': 'polite' },
    el('h2', {}, 'Standing order timeline'),
    el('p', {}, 'No standing order yet.'),
  );
  const invoiceRef = el('input', { autocomplete: 'off' });
  const scheduleRef = el('input', { autocomplete: 'off' });
  let invoiceLink = null;
  function clearLink() {
    if (invoiceLink) invoiceLink.remove();
    invoiceLink = null;
  }
  function render(view, direct) {
    const d = view.detail || {};
    if (view.kind === 'invoice') {
      invoiceRef.value = view.reference;
      clearLink();
      payer.replaceChildren(
        el('p', { class: 'eyebrow' }, 'Payer view'),
        el('h2', {}, 'Invoice ' + view.reference),
        el(
          'p',
          { class: 'invoice-amount' },
          d.amount ? money(d.amount) + ' USDC' : 'Amount unavailable',
        ),
        el('p', {}, 'Expires: ' + (d.expiresAt || 'Unknown')),
        el(
          'p',
          {},
          'Provider: ',
          statusBadge('intent', view.status),
          ' ',
          d.invoiceStatus ? statusBadge('invoice', d.invoiceStatus) : '',
        ),
        el('p', { class: 'mono' }, 'Provider ID: ' + (view.providerId || 'Not assigned')),
        el('p', { class: 'aside' }, 'On-chain success: not independently verified.'),
        el('p', { class: 'aside' }, 'Payment attribution: not established.'),
        ...(view.transferStatus ? [el('p', {}, 'Provider transfer: ' + view.transferStatus)] : []),
        ...(d.paidLate
          ? [el('p', { class: 'build-note' }, 'Provider reports payment after expiry.')]
          : []),
        explorerReferences(view),
      );
      if (direct && !view.repeated && view.paymentUrl) {
        const link = view.paymentUrl;
        invoiceLink = el(
          'div',
          { class: 'private-link' },
          el('p', {}, 'Private payer link. Shown only now, not saved.'),
          el('p', { class: 'mono' }, link),
          copyButton(() => link, 'Copy payer link'),
          el('button', { type: 'button', onclick: clearLink }, 'Dismiss'),
        );
        payer.append(invoiceLink);
      }
      return;
    }
    scheduleRef.value = view.reference;
    timeline.replaceChildren(
      el('h2', {}, 'Standing order ' + view.reference),
      el('p', { class: 'mono' }, 'Provider ID: ' + (view.providerId || 'Not assigned')),
      el(
        'p',
        {},
        'Provider: ',
        statusBadge('intent', view.status),
        ' ',
        d.scheduleStatus ? statusBadge('schedule', d.scheduleStatus) : '',
      ),
      el(
        'ol',
        { class: 'timeline' },
        el(
          'li',
          {},
          el('strong', {}, 'Terms'),
          (d.amount ? money(d.amount) + ' USDC' : 'Unknown amount') +
            ' every ' +
            (d.periodHours || 'unknown') +
            ' hours',
          el('p', { class: 'mono' }, d.destination || 'Recipient unavailable'),
        ),
        el(
          'li',
          {},
          el('strong', {}, 'Activation and token approval'),
          d.tokenApproval || 'Not established',
        ),
        el('li', {}, el('strong', {}, 'Next collection'), d.nextDueAt || 'Not scheduled'),
        el(
          'li',
          {},
          el('strong', {}, 'Last provider action'),
          d.lastAction || 'None',
          d.transfer ? el('p', {}, 'Provider transfer: ' + d.transfer.status) : '',
          d.transfer?.signature ? el('p', { class: 'mono' }, d.transfer.signature) : '',
        ),
        el(
          'li',
          {},
          el('strong', {}, 'Cancellation'),
          d.scheduleStatus === 'canceled'
            ? 'Cancelled · approval: ' + (d.tokenApproval || 'Unknown')
            : 'Not cancelled',
        ),
      ),
      el('p', { class: 'aside' }, 'On-chain success: not independently verified.'),
      el('p', { class: 'aside' }, 'Payment attribution: not established.'),
    );
    if (view.providerId)
      timeline.append(
        el(
          'div',
          { class: 'actions' },
          ...['activate', 'collect', 'cancel'].map((action) =>
            el(
              'button',
              {
                type: 'button',
                'data-action': action,
                onclick: () => reviewAction(view.reference, action),
              },
              action[0].toUpperCase() + action.slice(1),
            ),
          ),
        ),
      );
  }
  const flow = workflow({
    slip,
    say,
    scope: 'invoices',
    render,
    onLock: (locked) => {
      for (const form of [invoice, schedule])
        for (const control of form.querySelectorAll('input, button'))
          control.disabled = locked || (control.tagName === 'BUTTON' && !ready);
      for (const control of timeline.querySelectorAll('[data-action]'))
        control.disabled = locked || !ready;
    },
  });
  async function reviewAction(reference, action) {
    if (!ready) return;
    clearLink();
    await flow.preview(
      '/api/subscription-actions/preview',
      { reference, action },
      (p) => [
        ['Schedule', p.reference],
        ['Action', p.action],
        ['Provider status', p.status],
        ['Amount', money(p.amount) + ' USDC'],
        ['Period', String(p.periodHours) + ' hours'],
        ['Next due', p.nextDueAt || 'Not scheduled'],
        ['Reviewed version', p.updatedAt],
      ],
      'Approve ' + action,
    );
  }
  const create = (form, path, body, describe) =>
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!ready) return;
      clearLink();
      await flow.preview(path, body(), describe, 'Approve and create');
    });
  const val = (form, name) => form.elements.namedItem(name).value.trim();
  const whole = (s) => (/^\d+$/.test(s) ? parseInt(s, 10) : null);
  create(
    invoice,
    '/api/invoices/preview',
    () => ({
      reference: val(invoice, 'reference'),
      amount: val(invoice, 'amount'),
      minutes: whole(val(invoice, 'minutes')),
    }),
    (p) => [
      ['Invoice', p.reference],
      ['Amount', money(p.amount) + ' USDC'],
      ['Destination', p.to],
      ['Expires', p.expiresAt],
    ],
  );
  create(
    schedule,
    '/api/subscriptions/preview',
    () => ({
      reference: val(schedule, 'reference'),
      destination: val(schedule, 'destination'),
      amount: val(schedule, 'amount'),
      periodHours: whole(val(schedule, 'periodHours')),
    }),
    (p) => [
      ['Schedule', p.reference],
      ['Source', p.from],
      ['Recipient', p.destination],
      ['Amount', money(p.amount) + ' USDC'],
      ['Period', String(p.periodHours) + ' hours'],
    ],
  );
  for (const form of [invoice, schedule])
    form.addEventListener('input', () => {
      clearLink();
      flow.invalidate();
    });
  for (const input of [invoiceRef, scheduleRef])
    input.addEventListener('input', () => {
      clearLink();
      flow.invalidate();
    });
  const tracker = (kind, ref) =>
    el(
      'div',
      { class: 'card stack' },
      el('label', {}, 'Original ' + kind + ' reference', ref),
      el(
        'button',
        {
          type: 'button',
          onclick: () => {
            clearLink();
            flow.check(kind, ref.value.trim());
          },
        },
        'Check status',
      ),
    );
  root.replaceChildren(
    flow.recovery,
    el(
      'section',
      { class: 'invoice-layout' },
      el('div', {}, invoice, tracker('invoice', invoiceRef)),
      payer,
    ),
    slip,
    el(
      'section',
      { class: 'schedule-layout' },
      el('div', {}, schedule, tracker('subscription', scheduleRef)),
      timeline,
    ),
  );
  flow.refresh();
}
