import { api, copyButton, el, hideSlip, showSlip } from '../shared/kit.js';
import { decimalUnits } from '../shared/workflow.js';

// Local review notes only. Actual approval belongs to the terminal CLI.
export function mount(root, { say, slip }) {
  const field = (name, label, props = {}) =>
    el('label', {}, label, el('input', { name, autocomplete: 'off', ...props }));
  const feed = el('ol', { class: 'feed', 'aria-live': 'polite' });
  const proposed = el(
    'form',
    { class: 'stack', novalidate: '' },
    field('description', 'What should the agent buy?', {
      placeholder: 'e.g. A stablecoin market report',
    }),
    field('amount', 'Proposed sandbox USDC charge', { placeholder: '0.00', inputmode: 'decimal' }),
    el('button', { class: 'primary', type: 'submit' }, 'Add proposal'),
  );
  const recorded = el('div', { class: 'result', 'aria-live': 'polite' });
  const form = el(
    'form',
    { class: 'stack', novalidate: '' },
    field('description', 'What did the agent buy?', {
      maxlength: '200',
      placeholder: 'As shown in the pay session',
    }),
    field('amount', 'Sandbox USDC spent', { placeholder: '0.00', inputmode: 'decimal' }),
    field('signature', 'Signature (optional)'),
    el('button', { class: 'primary', type: 'submit' }, 'Review evidence'),
  );
  let generation = 0;
  let importing = false;
  let importUnknown = false;
  function invalidate() {
    generation++;
    hideSlip(slip);
  }
  const val = (f, name) => f.elements.namedItem(name).value.trim();
  const validAmount = (value) => {
    const n = decimalUnits(value);
    return n !== null && n > 0n;
  };
  proposed.addEventListener('submit', (event) => {
    event.preventDefault();
    invalidate();
    const description = val(proposed, 'description');
    const amount = val(proposed, 'amount');
    if (!description || !validAmount(amount)) {
      say('error', 'Enter an action and a positive decimal amount.');
      return;
    }
    const state = el('span', { class: 'status' }, 'Awaiting explicit approval');
    const item = el(
      'li',
      {},
      state,
      el('h3', {}, description),
      el('p', { class: 'charge' }, amount + ' sandbox USDC'),
    );
    const controls = el('div', { class: 'actions' });
    function decide(approved) {
      state.textContent = approved ? 'Reviewed locally · not executed' : 'Declined · not executed';
      controls.remove();
    }
    controls.append(
      el(
        'button',
        { type: 'button', class: 'primary', onclick: () => decide(true) },
        'Mark as reviewed',
      ),
      el('button', { type: 'button', onclick: () => decide(false) }, 'Decline'),
    );
    item.append(controls);
    feed.prepend(item);
    say('ok', 'Action added for local review only. No process started and no charge made.');
  });
  async function list() {
    const { imported } = await api('/api/imported-evidence');
    const { receipts } = await api('/api/seller-receipts').catch(() => ({ receipts: [] }));
    recorded.replaceChildren(
      el('h3', {}, 'Seller receipts'),
      ...receipts.map((r) =>
        el(
          'article',
          { class: 'evidence-entry' },
          el('span', { class: 'status', 'data-progress': 'unknown' }, 'Unverified'),
          el('p', {}, 'Sample seller saw ' + r.method + ' ' + r.path),
          el('p', { class: 'charge' }, r.priceUsd + ' sandbox USD'),
          el('p', { class: 'aside' }, r.observedAt),
          el('p', { class: 'aside' }, r.provenance),
        ),
      ),
      ...(receipts.length
        ? []
        : [el('p', { class: 'aside' }, 'No receipts yet. Run npm run seller and buy once.')]),
      el('h3', {}, 'Imported evidence'),
      ...imported.map((e) =>
        el(
          'article',
          { class: 'evidence-entry' },
          el('span', { class: 'status', 'data-progress': 'unknown' }, 'Unverified'),
          el('p', {}, e.description),
          el('p', { class: 'charge' }, e.amount + ' sandbox USDC'),
          el('p', { class: 'mono' }, e.signature || 'No signature'),
          el('p', { class: 'aside' }, e.observedAt),
          el('p', { class: 'aside' }, e.provenance),
          el(
            'p',
            { class: 'aside' },
            'Provider status, on-chain success and payment attribution are not established.',
          ),
        ),
      ),
      ...(imported.length ? [] : [el('p', { class: 'aside' }, 'Nothing recorded.')]),
    );
  }
  for (const f of [proposed, form]) f.addEventListener('input', invalidate);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (importing || importUnknown) return;
    invalidate();
    const body = {
      description: val(form, 'description'),
      amount: val(form, 'amount'),
      signature: val(form, 'signature'),
      observedAt: new Date().toISOString(),
    };
    if (!body.description || !validAmount(body.amount)) {
      say('error', 'Enter a description and a positive decimal amount.');
      return;
    }
    const ticket = generation;
    const approve = el('button', { class: 'primary', type: 'button' }, 'Approve evidence import');
    showSlip(slip, {
      title: 'Review unverified evidence',
      rows: [
        ['Description', body.description],
        ['Amount', body.amount + ' sandbox USDC'],
        ['Signature', body.signature || 'None'],
        ['Observed at', body.observedAt],
      ],
      notes: ['This is not payment approval or verification.'],
    });
    slip.append(approve);
    approve.addEventListener('click', async () => {
      if (ticket !== generation || importing || importUnknown) return;
      invalidate();
      importing = true;
      try {
        await api('/api/evidence/import', body);
        say('ok', 'Recorded as unverified sandbox evidence.');
        form.elements.namedItem('description').value = '';
        await list();
      } catch {
        importUnknown = true;
        say(
          'error',
          'Import outcome may be unknown. Check the existing evidence list before importing again.',
        );
      } finally {
        importing = false;
      }
    });
  });
  const command = 'npm run agentic';
  root.replaceChildren(
    el(
      'section',
      { class: 'terminal-panel' },
      el(
        'div',
        {},
        el('h2', {}, 'Payment session'),
        el('p', {}, 'Charges are approved in the official pay.sh CLI, not in this page.'),
      ),
      el(
        'div',
        {},
        el('pre', { class: 'command' }, el('code', {}, command)),
        copyButton(() => command, 'Copy command'),
      ),
    ),
    el(
      'div',
      { class: 'supervision' },
      el(
        'section',
        { class: 'feed-panel' },
        el('h2', {}, 'Purchase proposals'),
        el('p', { class: 'aside' }, 'Notes only. This page starts no agent and makes no payment.'),
        proposed,
        feed,
      ),
      el(
        'section',
        { class: 'evidence-panel' },
        el('h2', {}, 'Evidence import'),
        form,
        slip,
        el(
          'button',
          {
            type: 'button',
            onclick: async () => {
              try {
                await list();
                importUnknown = false;
                say(
                  'ok',
                  'Evidence list refreshed. Check existing entries before importing again.',
                );
              } catch (e) {
                say('error', e.message, e);
              }
            },
          },
          'Refresh evidence',
        ),
        recorded,
      ),
    ),
  );
  list().catch((e) => say('error', e.message, e));
}
