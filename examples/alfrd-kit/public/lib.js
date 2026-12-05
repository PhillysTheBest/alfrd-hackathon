export const $ = (id) => document.getElementById(id);

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') node.className = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value);
  }
  node.append(...children.flat());
  return node;
}

export async function api(path, body) {
  const response = await fetch(
    path,
    body === undefined
      ? {}
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
  );
  const data = await response.json().catch(() => ({}));
  if (!response.ok)
    throw Object.assign(new Error(data.error ?? `Request failed (HTTP ${response.status})`), {
      advice: data.advice ?? null,
      outcomeUnknown: data.outcomeUnknown === true,
    });
  return data;
}

export const short = (value) => `${value.slice(0, 4)}…${value.slice(-4)}`;
export function money(value) {
  const [whole, fraction = ''] = value.split('.');
  return `${whole}.${fraction.replace(/0+$/, '').padEnd(2, '0')}`;
}

// Each operation has its own words. Provider status is shown as reported, never as proof.
const WORDS = {
  intent: {
    planned: ['Planned', 'pending'],
    submitted: ['Sent, no answer yet', 'unknown'],
    accepted: ['Accepted by SDP', 'pending'],
    unknown: ['Outcome unknown', 'unknown'],
    error: ['Not sent', 'failed'],
  },
  payout: {
    pending: ['Queued', 'pending'],
    processing: ['Processing', 'pending'],
    confirmed: ['Paid', 'done'],
    failed: ['Failed', 'failed'],
    partially_failed: ['Partly paid, review failures', 'failed'],
    archived: ['Archived', 'pending'],
  },
  invoice: {
    awaiting_payment: ['Awaiting payment', 'pending'],
    paid: ['Paid', 'done'],
    canceled: ['Cancelled', 'failed'],
    expired: ['Expired', 'failed'],
  },
  schedule: {
    pending_activation: ['Awaiting activation', 'pending'],
    activating: ['Activating', 'pending'],
    active: ['Active', 'done'],
    updating: ['Updating', 'pending'],
    canceling: ['Cancelling', 'pending'],
    resuming: ['Resuming', 'pending'],
    paused: ['Paused', 'unknown'],
    canceled: ['Cancelled', 'failed'],
    expired: ['Expired', 'failed'],
  },
};
export function statusBadge(group, value) {
  const [label, progress] = WORDS[group]?.[value] ?? [String(value), 'unknown'];
  return el('span', { class: 'status', 'data-progress': progress }, label);
}

export function say(notice, kind, message, details = {}) {
  notice.replaceChildren();
  notice.hidden = message === undefined;
  if (message === undefined) return;
  notice.dataset.kind = kind;
  notice.append(el('p', {}, message));
  if (details.advice) notice.append(el('p', {}, details.advice));
  if (details.outcomeUnknown)
    notice.append(
      el(
        'p',
        {},
        'The operation may still have gone through. Check its status, and keep the same reference.',
      ),
    );
}

export function copyButton(getText, label = 'Copy') {
  const button = el('button', { class: 'link', type: 'button' }, label);
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(getText());
      button.textContent = 'Copied';
    } catch {
      button.textContent = 'Copy failed';
    }
    setTimeout(() => (button.textContent = label), 1500);
  });
  return button;
}
// <button data-copy-target="id"> copies the text of that element.
export function wireCopyButtons() {
  for (const button of document.querySelectorAll('[data-copy-target]')) {
    const target = document.getElementById(button.dataset.copyTarget);
    const label = button.textContent;
    button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(target?.textContent ?? '');
        button.textContent = 'Copied';
      } catch {
        button.textContent = 'Copy failed';
      }
      setTimeout(() => (button.textContent = label), 1500);
    });
  }
}

// Setup as three plain steps. The server reports finer checks; this groups them.
const STEPS = [
  { title: 'Add your API key', ids: ['api_key', 'credentials'] },
  { title: 'Choose your wallet', ids: ['wallet_selected', 'wallet_visible', 'wallet_executes'] },
  { title: 'Add test USDC', ids: ['funds'] },
];
const HELP = {
  api_key:
    'Create an API key in the SDP dashboard and add it to .env. The setup guide shows where.',
  credentials:
    'SDP did not accept the key. Check that you pasted all of it and that it came from a Sandbox project.',
  wallet_selected:
    "Add your wallet's custody ID to .env. Wallets this key can see are listed below.",
  wallet_visible:
    'The wallet in .env is not one this key can see. Use the custody ID that starts with cwlt_, not the provider ID.',
  wallet_executes: 'SDP says this wallet cannot send. Create a new wallet from the setup guide.',
  funds:
    'The wallet holds 0 test USDC. Request some from faucet.circle.com, choosing USDC on Solana Devnet.',
};
const STEP_WORDS = {
  done: ['Done', 'done'],
  now: ['Do this now', 'failed'],
  next: ['Next', 'pending'],
};
function stepState(checks, ids) {
  const mine = checks.filter((c) => ids.includes(c.id));
  if (mine.some((c) => c.status === 'fail')) return 'now';
  if (mine.length && mine.every((c) => c.status === 'ok')) return 'done';
  return 'next';
}
function renderReadiness(panel, readiness) {
  panel.hidden = readiness.state === 'ready';
  if (readiness.state === 'ready') return;
  panel.replaceChildren(
    el('h3', {}, 'Finish setup to send test payments'),
    el('p', { class: 'aside' }, readiness.summary),
    el(
      'ol',
      { class: 'checklist' },
      ...STEPS.map((step, index) => {
        const state = stepState(readiness.checks, step.ids);
        const failing = readiness.checks.find(
          (c) => step.ids.includes(c.id) && c.status === 'fail',
        );
        const [word, tone] = STEP_WORDS[state];
        return el(
          'li',
          { 'data-status': state },
          el('strong', {}, index + 1 + '. ' + step.title),
          el('span', { class: 'status', 'data-progress': tone }, word),
          ...(failing
            ? [
                el(
                  'small',
                  {},
                  HELP[failing.id] ?? failing.detail,
                  ' ',
                  el('code', {}, failing.label),
                ),
              ]
            : []),
        );
      }),
    ),
  );
  if (readiness.visibleWallets.length)
    panel.append(
      el('p', {}, 'Wallets this key can see (use the custody ID):'),
      el(
        'ul',
        { class: 'mono' },
        ...readiness.visibleWallets.map((w) => el('li', {}, w.custodyId + ' ' + w.address)),
      ),
    );
  panel.append(
    el(
      'p',
      { class: 'aside' },
      readiness.restartRequired
        ? 'After editing .env, stop this server with Ctrl+C and run the same npm run command again.'
        : 'Reload this page once it is fixed.',
    ),
    el('a', { href: '/sdp/' }, 'Open the SDP setup guide'),
  );
}

// Fetches readiness, shows the checklist when something is missing and disables every
// control marked data-needs-ready. Returns the readiness so a page can show wallet details.
export async function applyReadiness(panel) {
  const controls = () => document.querySelectorAll('[data-needs-ready]');
  try {
    const readiness = await api('/api/readiness');
    renderReadiness(panel, readiness);
    for (const control of controls()) control.disabled = readiness.state !== 'ready';
    return readiness;
  } catch (e) {
    panel.hidden = false;
    panel.replaceChildren(el('h3', {}, 'The local server did not answer'), el('p', {}, e.message));
    for (const control of controls()) control.disabled = true;
    return null;
  }
}

// A review slip: the exact values, notes, and an approve button that only exists when the
// server issued a token for exactly these values.
export function showSlip(
  slip,
  { title, rows, notes = [], repeat, token, approveLabel, onApprove },
) {
  slip.replaceChildren(
    el('h3', {}, title ?? (token ? 'Ready to send' : 'Not sent')),
    el(
      'dl',
      {},
      ...rows.map(([term, value]) => el('div', {}, el('dt', {}, term), el('dd', {}, value))),
    ),
  );
  if (notes.length) slip.append(el('ul', {}, ...notes.map((n) => el('li', {}, n))));
  if (repeat)
    slip.append(
      el(
        'p',
        { class: 'aside' },
        `This reference exists (${repeat}). Approving again resumes that same operation; it cannot create a second one.`,
      ),
    );
  const actions = el('div', { class: 'actions' });
  if (token) {
    const approve = el(
      'button',
      { class: 'primary', type: 'button' },
      approveLabel ?? 'Approve and send',
    );
    approve.addEventListener('click', async () => {
      approve.disabled = true;
      await onApprove(token);
    });
    actions.append(approve);
  }
  actions.append(
    el('button', { type: 'button', onclick: () => hideSlip(slip) }, token ? 'Cancel' : 'Close'),
  );
  slip.append(actions);
  slip.hidden = false;
  slip.scrollIntoView({ block: 'nearest' });
}
export function hideSlip(slip) {
  slip.hidden = true;
  slip.replaceChildren();
}
