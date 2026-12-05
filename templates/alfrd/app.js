// alfrd screens. One page, four views by hash: #clock, #manager, #payrun[/<run_id>],
// #payslip[/<worker_id>/<period>]. Every status shown is read back from /api/alfrd/* (CONTRACT §9).
// With ?mock=1 the same calls go to mock.js instead, and every screen carries a MOCK DATA badge.
import { $, el, money, short, copyButton } from '../shared/kit.js';

const MOCK = new URLSearchParams(location.search).get('mock') === '1';
const mock = MOCK ? await import('./mock.js') : null;
const POLL_MS = 3000;

// ---------- API ----------

class ApiError extends Error {}
async function call(method, path, body) {
  if (mock) {
    try {
      return await mock.mockApi(method, path, body);
    } catch (e) {
      throw Object.assign(new ApiError(e.message), e);
    }
  }
  const response = await fetch(
    path,
    method === 'GET'
      ? {}
      : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
  );
  // The server tags responses touched by its mock payments (ALFRD_PAY=mock) with this header.
  if (response.headers.get('X-Alfrd-Mock')) markMockPay();
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    // v1.1: extras sit beside `error` in the body, e.g. { error, paid: [...] } or { error, run }.
    const { error: err = {}, ...extra } = data;
    throw Object.assign(new ApiError(err.message ?? `Request failed (HTTP ${response.status})`), {
      ...extra,
      ...err,
      status: response.status,
      code: err.code ?? 'HTTP_' + response.status,
    });
  }
  return data;
}
const get = (path) => call('GET', '/api/alfrd' + path);
const post = (path, body) => call('POST', '/api/alfrd' + path, body);

// ---------- formatting (integers only for money) ----------

const gbp = (pence) =>
  (pence < 0 ? '−£' : '£') +
  Math.floor(Math.abs(pence) / 100).toLocaleString('en-GB') +
  '.' +
  String(Math.abs(pence) % 100).padStart(2, '0');
const hm = (minutes) => `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
const usdc = (s) => money(s) + ' test USDC';
const rateText = (w) =>
  w.rate_type === 'hourly' ? gbp(w.rate_pence) + '/h' : gbp(w.rate_pence) + '/day';
const weekNo = (period) => 'Week ' + Number(period.split('-W')[1]);
const londonToday = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(new Date());
const dayName = (date) =>
  new Date(date + 'T12:00:00Z').toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
function isoWeek(date) {
  const d = new Date(date + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) + 3); // Thursday of this week
  const year = d.getUTCFullYear();
  const week = 1 + Math.floor((d - Date.UTC(year, 0, 1)) / 864e5 / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}
const thisWeek = () => isoWeek(londonToday());

const LEG = {
  pending: ['Queued', 'pending'],
  processing: ['Processing', 'pending'],
  confirmed: ['Confirmed', 'done'],
  finalized: ['Finalized', 'done'],
  failed: ['Failed', 'failed'],
};
const RUN = {
  draft: ['Preview, nothing sent', 'unknown'],
  pending: ['Sending', 'pending'],
  paid: ['Paid ✓', 'done'],
  failed: ['Not sent', 'failed'],
  partially_failed: ['Partly paid', 'failed'],
  unknown: ["We don't know yet", 'unknown'],
};
const ENTRY = {
  submitted: ['Waiting for approval', 'pending'],
  approved: ['Approved', 'done'],
  rejected: ['Rejected', 'failed'],
};
// v1.4 client stage invoices (CONTRACT §2 InvoiceStatus).
const INVOICE = {
  draft: ['Not sent yet', 'unknown'],
  awaiting_payment: ['Waiting for the client', 'pending'],
  paid: ['Paid ✓', 'done'],
  canceled: ['Canceled', 'failed'],
  expired: ['Link expired', 'failed'],
  unknown: ["We don't know yet", 'unknown'],
};
// "12.50" or "12" → 1250 pence, string maths only (no floats near money). null if not a price.
function penceFrom(text) {
  const m = /^£?\s*(\d{1,6})(?:\.(\d{1,2}))?$/.exec(String(text).trim().replace(/,/g, ''));
  return m ? Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0')) : null;
}
const badge = (map, value) => {
  const [label, tone] = map[value] ?? [value ? String(value) : 'Not known yet', 'unknown'];
  return el('span', { class: 'status', 'data-progress': tone }, label);
};

// A signature link. Mock signatures are not on chain, so they never become Explorer links.
function sigLink(signature, explorer) {
  if (!signature) return el('span', { class: 'aside' }, 'No signature yet');
  if (MOCK || mockPay || signature.startsWith('MOCK'))
    return el(
      'span',
      { class: 'mono mock-sig', title: signature },
      short(signature) + ' (MOCK, not on chain)',
    );
  const href = explorer ?? `https://explorer.solana.com/tx/${signature}?cluster=devnet`;
  return el(
    'a',
    { class: 'mono', href, target: '_blank', rel: 'noopener noreferrer' },
    short(signature) + ' ↗ Explorer',
  );
}
const scaleLabel = () => el('span', { class: 'scale' }, 'DEMO SCALE £1 = 0.01 USDC');

// ---------- page chrome ----------

const view = $('view');
function say(kind, message, extra) {
  const notice = $('notice');
  notice.hidden = !message;
  notice.replaceChildren();
  if (!message) return;
  notice.dataset.kind = kind;
  notice.append(el('p', {}, message));
  if (extra) notice.append(extra);
}
const sayError = (e) => say('error', e.message);
const busy = (button, label) => {
  button.disabled = true;
  if (label) button.textContent = label;
};
const card = (...children) => el('div', { class: 'card' }, ...children);
const heading = (title, lede) =>
  el(
    'div',
    { class: 'view-head' },
    el('h1', {}, title),
    lede ? el('p', { class: 'lede' }, lede) : '',
  );
const field = (label, input) => el('label', {}, label, input);
const options = (items, value) =>
  items.map(([v, text]) => {
    const o = el('option', { value: v }, text);
    if (v === value) o.selected = true;
    return o;
  });

let mockPay = false;
function markMockPay() {
  if (mockPay) return;
  mockPay = true;
  $('mock-badge').hidden = false;
  $('mock-badge').textContent = 'MOCK PAYMENTS';
  $('mode').textContent = 'Mock payments · nothing is sent';
}

if (MOCK) {
  $('mock-badge').hidden = false;
  $('mode').textContent = 'Mock · nothing is sent';
  $('mock-reset').hidden = false;
  $('mock-reset').addEventListener('click', () => {
    mock.resetMock();
    location.hash = '#manager';
    route();
  });
}

let pollTimer;
let routeId = 0;
// quiet: re-read the same view in place (polling, Check status) without blanking it.
async function route(quiet = false) {
  clearTimeout(pollTimer);
  const id = ++routeId;
  const [name, ...params] = (location.hash.slice(1) || 'clock').split('/');
  for (const a of document.querySelectorAll('.tabs a'))
    a.toggleAttribute('aria-current', a.dataset.view === name);
  if (quiet !== true) {
    say();
    view.replaceChildren(el('p', { class: 'aside' }, 'Loading…'));
  }
  const render = VIEWS[name] ?? VIEWS.clock;
  try {
    const node = await render(params.map(decodeURIComponent), () => id === routeId);
    if (id === routeId && node) view.replaceChildren(node);
  } catch (e) {
    if (id !== routeId) return;
    view.replaceChildren();
    sayError(e);
  }
}
addEventListener('hashchange', () => route());

// Keep the mock flag when moving between views.
const href = (hash) => (MOCK ? location.search : '') + hash;

// ---------- #clock: worker logs today's hours ----------

async function clockView() {
  const [workers, sites] = await Promise.all([get('/workers'), get('/sites')]);
  const worker = el('select', { required: '' }, ...options(workers.map((w) => [w.id, w.name])));
  const date = el('input', { type: 'date', value: londonToday(), required: '' });
  const site = el('select', { required: '' }, ...options(sites.map((s) => [s.id, s.name])));
  const task = el('input', {
    placeholder: 'e.g. Blockwork, plot 14',
    required: '',
    autocomplete: 'off',
  });
  const timeIn = el('input', { type: 'time', value: '07:30', required: '' });
  const timeOut = el('input', { type: 'time', value: '16:00', required: '' });
  const brk = el('input', {
    type: 'number',
    value: '30',
    min: '0',
    step: '5',
    inputmode: 'numeric',
  });
  const submit = el('button', { type: 'submit', class: 'primary' }, 'Submit hours');
  const saved = el('div');
  const week = el('div');

  async function showWeek() {
    const w = workers.find((x) => x.id === worker.value);
    const period = isoWeek(date.value || londonToday());
    const entries = (await get(`/entries?period=${period}`)).filter((e) => e.worker_id === w.id);
    week.replaceChildren(
      card(
        el('h2', {}, `${w.name}: ${weekNo(period)}`),
        entries.length
          ? el(
              'ul',
              { class: 'rows' },
              ...entries
                .sort((a, b) => (a.date < b.date ? -1 : 1))
                .map((e) =>
                  el(
                    'li',
                    { class: e.status === 'rejected' ? 'is-rejected' : '' },
                    el('strong', {}, dayName(e.date)),
                    el('span', {}, `${e.time_in}–${e.time_out} · ${hm(e.minutes)}`),
                    badge(ENTRY, e.status),
                    e.reject_reason ? el('small', {}, 'Reason: ' + e.reject_reason) : '',
                  ),
                ),
            )
          : el('p', { class: 'aside' }, 'Nothing logged this week yet.'),
      ),
    );
  }

  const form = el(
    'form',
    { class: 'card form-grid', novalidate: '' },
    field(el('span', {}, 'Who are you? ', el('span', { class: 'mock-tag' }, 'MOCK LOGIN')), worker),
    field('Date', date),
    field('Site', site),
    field('Task', task),
    el(
      'div',
      { class: 'row-3' },
      field('Time in', timeIn),
      field('Time out', timeOut),
      field('Break (min)', brk),
    ),
    el('div', { class: 'actions' }, submit),
  );
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!task.value.trim()) return say('error', 'Say what you worked on today.');
    busy(submit, 'Saving…');
    say();
    try {
      const entry = await post('/entries', {
        worker_id: worker.value,
        date: date.value,
        site_id: site.value,
        task: task.value.trim(),
        time_in: timeIn.value,
        time_out: timeOut.value,
        break_minutes: Number(brk.value),
      });
      // Show what the server saved, not what was typed.
      saved.replaceChildren(
        el(
          'div',
          { class: 'card saved' },
          el('h2', {}, 'Saved'),
          el(
            'dl',
            {},
            ...[
              ['Date', dayName(entry.date)],
              ['Site', sites.find((s) => s.id === entry.site_id)?.name ?? entry.site_id],
              ['Task', entry.task],
              [
                'Hours',
                `${entry.time_in}–${entry.time_out}, ${entry.break_minutes} min break = ${hm(entry.minutes)}`,
              ],
            ].map(([t, d]) => el('div', {}, el('dt', {}, t), el('dd', {}, d))),
          ),
          el(
            'p',
            {},
            badge(ENTRY, entry.status),
            ' Your site manager approves it before it can be paid.',
          ),
          el('p', { class: 'aside mono' }, 'Entry ' + entry.id),
        ),
      );
      await showWeek();
    } catch (e) {
      sayError(e);
    } finally {
      submit.disabled = false;
      submit.textContent = 'Submit hours';
    }
  });
  const receipts = await receiptCard(workers, () => worker.value);
  worker.addEventListener(
    'change',
    () => (saved.replaceChildren(), showWeek(), receipts.refresh()),
  );
  date.addEventListener('change', showWeek);
  await showWeek();
  return el(
    'div',
    {},
    heading("Log today's hours", 'Takes a minute. Your manager approves them the same day.'),
    form,
    saved,
    week,
    receipts.node,
  );
}

// v1.4: a worker logs a receipt (materials, fuel) against a job. Once the manager approves it,
// it is paid back in that week's pay run, on top of net pay and outside CIS.
async function receiptCard(workers, workerId) {
  // A server without the v1.4 routes must not break hour logging: show a note instead.
  let jobs, sites;
  try {
    [jobs, sites] = await Promise.all([get('/jobs'), get('/sites')]);
  } catch (e) {
    return {
      refresh: async () => {},
      node: card(
        el('h2', {}, 'Receipts'),
        el(
          'p',
          { class: 'aside' },
          'Receipts are not available on this server yet (' + e.message + ').',
        ),
      ),
    };
  }
  const siteName = (id) => sites.find((s) => s.id === id)?.name ?? id;
  const list = el('div');
  const refresh = async () => {
    const w = workers.find((x) => x.id === workerId());
    const mine = (await get('/expenses')).filter((x) => x.worker_id === w.id);
    list.replaceChildren(
      mine.length
        ? el(
            'ul',
            { class: 'rows' },
            ...mine
              .sort((a, b) => (a.date < b.date ? 1 : -1))
              .map((x) =>
                el(
                  'li',
                  { class: x.status === 'rejected' ? 'is-rejected' : '' },
                  el('strong', {}, `${gbp(x.amount_pence)} · ${x.what}`),
                  el('span', {}, `${dayName(x.date)} · ${weekNo(isoWeek(x.date))}`),
                  badge(ENTRY, x.status),
                  x.reject_reason ? el('small', {}, 'Reason: ' + x.reject_reason) : '',
                ),
              ),
          )
        : el('p', { class: 'aside' }, `No receipts from ${w.name} yet.`),
    );
  };
  if (!jobs.length) {
    return {
      refresh: async () => {},
      node: card(
        el('h2', {}, 'Receipts'),
        el(
          'p',
          { class: 'aside' },
          'There are no jobs yet, so there is nothing to log a receipt against. Add a job on the ',
          el('a', { href: href('#invoices') }, 'Invoices'),
          ' tab first.',
        ),
      ),
    };
  }
  const job = el(
    'select',
    { required: '' },
    ...options(jobs.map((j) => [j.id, `${j.client} · ${siteName(j.site_id)}`])),
  );
  const date = el('input', { type: 'date', value: londonToday(), required: '' });
  const amount = el('input', {
    inputmode: 'decimal',
    placeholder: 'e.g. 42.50',
    autocomplete: 'off',
    required: '',
  });
  const what = el('input', {
    placeholder: 'e.g. Mortar mix, 10 bags',
    autocomplete: 'off',
    required: '',
  });
  const submit = el('button', { type: 'submit', class: 'primary' }, 'Submit receipt');
  const form = el(
    'form',
    { class: 'card form-grid', novalidate: '' },
    el('h2', {}, 'Log a receipt'),
    el(
      'p',
      { class: 'aside' },
      'Paid for materials or fuel yourself? Once approved, it is paid back with that week’s hours (you need approved hours that week). No CIS is taken off it.',
    ),
    field('Job', job),
    field('Date', date),
    field('Amount (£)', amount),
    field('What for', what),
    el('div', { class: 'actions' }, submit),
    el('h2', {}, 'Your receipts'),
    list,
  );
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const pence = penceFrom(amount.value);
    if (!pence) return say('error', 'Enter the amount in pounds, e.g. 42.50.');
    if (!what.value.trim()) return say('error', 'Say what the receipt is for.');
    busy(submit, 'Saving…');
    say();
    try {
      const x = await post('/expenses', {
        worker_id: workerId(),
        job_id: job.value,
        date: date.value,
        amount_pence: pence,
        what: what.value.trim(),
      });
      say('ok', `Receipt saved: ${gbp(x.amount_pence)}, ${x.what}. Waiting for approval.`);
      amount.value = '';
      what.value = '';
      await refresh();
    } catch (e) {
      sayError(e);
    } finally {
      submit.disabled = false;
      submit.textContent = 'Submit receipt';
    }
  });
  await refresh();
  return { refresh, node: form };
}

// ---------- #manager: what needs my attention today ----------

async function managerView() {
  const [attention, workers] = await Promise.all([get('/attention'), get('/workers')]);
  const name = (id) => workers.find((w) => w.id === id)?.name ?? id;
  const manager = el('input', { value: 'Site manager', autocomplete: 'off' });
  const root = el('div', {}, heading('Needs your attention today'));
  root.append(
    card(
      field(
        el('span', {}, 'Approving as ', el('span', { class: 'mock-tag' }, 'MOCK LOGIN')),
        manager,
      ),
    ),
  );

  const decide = async (entry, action, body, buttons) => {
    buttons.forEach((b) => (b.disabled = true));
    try {
      await post(`/entries/${entry.id}/${action}`, {
        manager: manager.value.trim() || 'Site manager',
        ...body,
      });
      say(
        'ok',
        `${name(entry.worker_id)}, ${dayName(entry.date)}: ${action === 'approve' ? 'approved' : 'rejected'}.`,
      );
      // Reload from the API; the row leaves only because the server says it is decided.
      const fresh = await managerView();
      view.replaceChildren(fresh);
    } catch (e) {
      sayError(e);
      buttons.forEach((b) => (b.disabled = false));
    }
  };

  const hours = attention.submitted.sort((a, b) =>
    a.worker_id + a.date < b.worker_id + b.date ? -1 : 1,
  );
  root.append(
    el(
      'section',
      { class: 'card' },
      el('h2', {}, `Hours to approve (${hours.length})`),
      hours.length
        ? el(
            'ul',
            { class: 'rows approvals' },
            ...hours.map((e) => {
              const approve = el('button', { type: 'button', class: 'primary' }, 'Approve');
              const reject = el('button', { type: 'button' }, 'Reject');
              const reason = el('input', {
                placeholder: 'Reason, e.g. not on site',
                autocomplete: 'off',
              });
              const confirm = el(
                'button',
                { type: 'button', class: 'danger' },
                'Reject with reason',
              );
              const rejectBox = el('div', { class: 'reject-box', hidden: '' }, reason, confirm);
              const all = [approve, reject, confirm];
              approve.addEventListener('click', () => decide(e, 'approve', {}, all));
              reject.addEventListener('click', () => {
                rejectBox.hidden = false;
                reason.focus();
              });
              confirm.addEventListener('click', () => {
                if (!reason.value.trim()) return say('error', 'Give the worker a reason.');
                decide(e, 'reject', { reason: reason.value.trim() }, all);
              });
              return el(
                'li',
                {},
                el('strong', {}, `${name(e.worker_id)} · ${dayName(e.date)}`),
                el(
                  'span',
                  {},
                  `${e.time_in}–${e.time_out}, ${e.break_minutes} min break = ${hm(e.minutes)}`,
                ),
                el('small', {}, e.task),
                el('div', { class: 'actions' }, approve, reject),
                rejectBox,
              );
            }),
          )
        : el('p', { class: 'aside' }, 'All submitted hours are decided.'),
    ),
  );

  // v1.4 receipts waiting for a decision. Same one-tap approve, or reject with a reason.
  const receipts = (await get('/expenses?status=submitted').catch(() => [])).sort((a, b) =>
    a.worker_id + a.date < b.worker_id + b.date ? -1 : 1,
  );
  const decideReceipt = async (x, action, body, buttons) => {
    buttons.forEach((b) => (b.disabled = true));
    try {
      await post(`/expenses/${x.id}/${action}`, {
        manager: manager.value.trim() || 'Site manager',
        ...body,
      });
      say(
        'ok',
        `${name(x.worker_id)}'s receipt, ${gbp(x.amount_pence)}: ${action === 'approve' ? 'approved' : 'rejected'}.`,
      );
      view.replaceChildren(await managerView());
    } catch (e) {
      sayError(e);
      buttons.forEach((b) => (b.disabled = false));
    }
  };
  if (receipts.length)
    root.append(
      el(
        'section',
        { class: 'card' },
        el('h2', {}, `Receipts to approve (${receipts.length})`),
        el(
          'ul',
          { class: 'rows approvals' },
          ...receipts.map((x) => {
            const approve = el('button', { type: 'button', class: 'primary' }, 'Approve');
            const reject = el('button', { type: 'button' }, 'Reject');
            const reason = el('input', {
              placeholder: 'Reason, e.g. no receipt photo',
              autocomplete: 'off',
            });
            const confirm = el('button', { type: 'button', class: 'danger' }, 'Reject with reason');
            const rejectBox = el('div', { class: 'reject-box', hidden: '' }, reason, confirm);
            const all = [approve, reject, confirm];
            approve.addEventListener('click', () => decideReceipt(x, 'approve', {}, all));
            reject.addEventListener('click', () => {
              rejectBox.hidden = false;
              reason.focus();
            });
            confirm.addEventListener('click', () => {
              if (!reason.value.trim()) return say('error', 'Give the worker a reason.');
              decideReceipt(x, 'reject', { reason: reason.value.trim() }, all);
            });
            return el(
              'li',
              {},
              el('strong', {}, `${name(x.worker_id)} · receipt ${gbp(x.amount_pence)}`),
              el('span', {}, x.what),
              el('small', {}, `${dayName(x.date)} · paid back in ${weekNo(isoWeek(x.date))}`),
              el('div', { class: 'actions' }, approve, reject),
              rejectBox,
            );
          }),
        ),
      ),
    );

  const runs = [
    ...attention.unknown.map((r) => [r, 'Check whether it went through. Do not pay again.']),
    ...attention.failed.map((r) => [r, r.error?.message ?? 'Some or all of it did not send.']),
    ...attention.pending.map((r) => [r, 'Sending now. Nothing to do but wait.']),
  ];
  root.append(
    el(
      'section',
      { class: 'card' },
      el('h2', {}, `Payments (${runs.length})`),
      runs.length
        ? el(
            'ul',
            { class: 'rows' },
            ...runs.map(([r, why]) =>
              el(
                'li',
                {},
                el('strong', {}, `${weekNo(r.period)} pay run`),
                badge(RUN, r.status),
                el('small', {}, why),
                el('a', { href: href('#payrun/' + r.id) }, 'Open pay run →'),
              ),
            ),
          )
        : el('p', { class: 'aside' }, 'No payments are waiting on you.'),
      el('p', {}, el('a', { href: href('#payrun') }, `Preview ${weekNo(thisWeek())} pay run →`)),
    ),
  );
  return root;
}

// ---------- #payrun: what am I about to pay, and did it land ----------

let heldTokens = null; // { runId, tokens } in memory only; never stored.

async function payrunView([runId], current) {
  const workers = await get('/workers');
  if (!runId) return payrunStart(workers);
  const run = await get('/payruns/' + encodeURIComponent(runId));
  // While pending, re-read the run every 3 s. Each read is a fresh GET, nothing is kept locally.
  if (run.status === 'pending') pollTimer = setTimeout(() => current() && route(true), POLL_MS);
  return renderRun(run, workers);
}

function payrunStart(workers, period = thisWeek()) {
  const input = el('input', { value: period, pattern: '\\d{4}-W\\d{2}', autocomplete: 'off' });
  const go = el('button', { type: 'submit', class: 'primary' }, 'Preview pay run');
  const form = el(
    'form',
    { class: 'card form-grid', novalidate: '' },
    field('Week (ISO, e.g. 2026-W49)', input),
    el(
      'p',
      { class: 'aside' },
      'Preview sends nothing. You see every amount before any money moves.',
    ),
    el('div', { class: 'actions' }, go),
  );
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    preview(input.value.trim(), go, workers);
  });
  return el(
    'div',
    {},
    heading('Pay run', 'What exactly am I about to pay, and did it land?'),
    form,
  );
}

async function preview(period, button, workers) {
  busy(button, 'Checking…');
  say();
  try {
    const { run, tokens, balance } = await post('/payruns/preview', { period });
    heldTokens = { runId: run.id, tokens, balance };
    showRun(run.id); // re-renders from GET; tokens stay in memory
  } catch (e) {
    button.disabled = false;
    button.textContent = 'Preview pay run';
    if (e.code === 'ALREADY_PAID') return view.replaceChildren(alreadyPaid(period, e, workers));
    if (e.code === 'RUN_IN_PROGRESS' && e.run) {
      showRun(e.run.id);
      return say('error', e.message);
    }
    sayError(e);
  }
}

// A retry reuses the same run id (CONTRACT v1.1 §8), so the hash may not change.
function showRun(id) {
  if (location.hash === '#payrun/' + id) route(true);
  else location.hash = '#payrun/' + id;
}

function alreadyPaid(period, e, workers) {
  const links = e.paid ?? [];
  const name = (id) => workers.find((w) => w.id === id)?.name ?? id;
  return el(
    'div',
    {},
    heading(
      `${weekNo(period)} is already paid`,
      'A second request for the same worker-week is refused, not paid again.',
    ),
    card(
      el(
        'ul',
        { class: 'rows' },
        ...links.map((l) =>
          el(
            'li',
            {},
            el('strong', {}, name(l.worker_id)),
            sigLink(l.signature, l.explorer),
            el('a', { href: href(`#payslip/${l.worker_id}/${period}`) }, 'Open payslip →'),
          ),
        ),
      ),
    ),
  );
}

function renderRun(run, workers) {
  const name = (id) => workers.find((w) => w.id === id)?.name ?? id;
  const worker = (id) => workers.find((w) => w.id === id);
  const sent = run.status !== 'draft';
  // v1.4: approved receipts ride in the worker leg, outside CIS. Show the column only when used,
  // so a week without receipts (the golden W49) looks exactly as before.
  const expenses = run.totals.expenses_pence ?? 0;
  const total = run.totals.net_pence + run.totals.cis_pence + expenses;
  const totalUsdc = sumUsdc([...run.lines.map((l) => l.usdc), run.reserve.usdc]);

  const rows = run.lines.map((l) => {
    const w = worker(l.worker_id);
    return el(
      'tr',
      {},
      el(
        'th',
        { scope: 'row' },
        name(l.worker_id),
        el('small', { class: 'mono' }, short(l.wallet)),
      ),
      el('td', { 'data-label': 'Days' }, String(l.days)),
      el('td', { 'data-label': 'Hours' }, w?.rate_type === 'day' ? 'day rate' : hm(l.minutes)),
      el('td', { 'data-label': 'Rate' }, w ? rateText(w) : '—'),
      el('td', { 'data-label': 'Gross' }, gbp(l.gross_pence)),
      el('td', { 'data-label': 'CIS' }, `${l.cis_pct}% · ${gbp(l.cis_pence)}`),
      el('td', { 'data-label': 'Net' }, el('strong', {}, gbp(l.net_pence))),
      ...(expenses
        ? [el('td', { 'data-label': 'Receipts' }, l.expenses_pence ? gbp(l.expenses_pence) : '—')]
        : []),
      el('td', { 'data-label': 'Sends' }, usdc(l.usdc)),
      ...(sent
        ? [
            el(
              'td',
              { 'data-label': 'Status' },
              badge(LEG, l.status),
              el('div', {}, sigLink(l.signature)),
              l.error ? el('small', { class: 'error-text' }, l.error) : '',
              run.status === 'paid' || l.status === 'confirmed' || l.status === 'finalized'
                ? el('a', { href: href(`#payslip/${l.worker_id}/${run.period}`) }, 'Payslip →')
                : '',
            ),
          ]
        : []),
    );
  });
  rows.push(
    el(
      'tr',
      { class: 'reserve-row' },
      el(
        'th',
        { scope: 'row' },
        'CIS tax reserve',
        el('small', { class: 'mono' }, short(run.reserve.wallet)),
      ),
      el(
        'td',
        { colspan: '5', 'data-label': 'Reference (SDP)' },
        el('small', { class: 'mono wrap' }, run.reserve.reference),
      ),
      el('td', { 'data-label': 'Net' }, el('strong', {}, gbp(run.totals.cis_pence))),
      ...(expenses ? [el('td', { 'data-label': 'Receipts' }, '—')] : []),
      el('td', { 'data-label': 'Sends' }, usdc(run.reserve.usdc)),
      ...(sent
        ? [
            el(
              'td',
              { 'data-label': 'Status' },
              badge(LEG, run.reserve.status),
              el('div', {}, sigLink(run.reserve.signature)),
            ),
          ]
        : []),
    ),
  );

  const table = el(
    'div',
    { class: 'table-wrap' },
    el(
      'table',
      { class: 'payrun' },
      el(
        'thead',
        {},
        el(
          'tr',
          {},
          ...[
            'Worker',
            'Days',
            'Hours',
            'Rate',
            'Gross',
            'CIS',
            'Net',
            ...(expenses ? ['Receipts'] : []),
            'Sends',
            ...(sent ? ['Status'] : []),
          ].map((h) => el('th', { scope: 'col' }, h)),
        ),
      ),
      el('tbody', {}, ...rows),
      el(
        'tfoot',
        {},
        el(
          'tr',
          {},
          el('th', { scope: 'row' }, 'Total'),
          el('td', { colspan: '3' }),
          el('td', { 'data-label': 'Gross' }, gbp(run.totals.gross_pence)),
          el('td', { 'data-label': 'CIS' }, gbp(run.totals.cis_pence)),
          el('td', { 'data-label': 'Out' }, el('strong', {}, gbp(total))),
          ...(expenses ? [el('td', { 'data-label': 'Receipts' }, gbp(expenses))] : []),
          el('td', { 'data-label': 'Sends' }, el('strong', {}, usdc(totalUsdc))),
          ...(sent ? [el('td')] : []),
        ),
      ),
    ),
  );

  const facts = el(
    'dl',
    { class: 'facts-list' },
    ...[
      ['Run', run.id],
      ['Batch reference', run.payout_reference],
      ['Timesheet hash', short(run.hash)],
      ...(run.batch_id ? [['SDP batch', run.batch_id]] : []),
      ...(heldTokens?.runId === run.id && heldTokens.balance
        ? [['Employer balance', usdc(heldTokens.balance)]]
        : []),
    ].map(([t, d]) => el('div', {}, el('dt', {}, t), el('dd', { class: 'mono' }, d))),
  );

  const node = el(
    'div',
    { 'data-status': run.status },
    heading(`${weekNo(run.period)} pay run`, ''),
    el('p', {}, badge(RUN, run.status), ' ', scaleLabel()),
    card(table, facts),
    runActions(run, workers, totalUsdc),
  );
  return node;
}

function payButton(run, held, workers, label) {
  const pay = el('button', { type: 'button', class: 'primary big' }, label);
  pay.addEventListener('click', async () => {
    busy(pay, 'Sending…'); // disabled on the first click; the server is the backstop
    heldTokens = null;
    try {
      await post(`/payruns/${run.id}/pay`, { tokens: held });
    } catch (e) {
      if (e.code === 'ALREADY_PAID')
        return view.replaceChildren(alreadyPaid(run.period, e, workers));
      sayError(e);
    }
    route(true);
  });
  return pay;
}

function sumUsdc(values) {
  const base = values.reduce((t, v) => {
    const [w, f = ''] = v.split('.');
    return t + BigInt(w) * 1_000_000n + BigInt(f.padEnd(6, '0').slice(0, 6));
  }, 0n);
  return `${base / 1_000_000n}.${String(base % 1_000_000n).padStart(6, '0')}`;
}

function runActions(run, workers, totalUsdc) {
  const box = el('div', { class: 'card run-actions' });
  const again = (label, note) => {
    const b = el('button', { type: 'button', class: 'primary' }, label);
    b.addEventListener('click', () => preview(run.period, b, workers));
    return [b, note ? el('p', { class: 'aside' }, note) : ''];
  };
  switch (run.status) {
    case 'draft': {
      const held = heldTokens?.runId === run.id ? heldTokens.tokens : null;
      if (!held) {
        box.append(
          el(
            'p',
            {},
            'This preview has no approval attached any more (approvals last 5 minutes and live only in this tab).',
          ),
          ...again('Preview again'),
        );
        break;
      }
      // v1.2: an empty payoutToken means only the CIS reserve is sent.
      if (held.payoutToken === '') {
        box.append(
          payButton(
            run,
            held,
            workers,
            `Approve and pay CIS reserve ${money(run.reserve.usdc)} test USDC`,
          ),
        );
        break;
      }
      const pay = payButton(run, held, workers, `Approve and pay ${money(totalUsdc)} test USDC`);
      box.append(
        el(
          'p',
          {},
          'Check every line. Approving sends the worker payments and the CIS reserve from the employer wallet.',
        ),
        pay,
      );
      break;
    }
    case 'pending':
      box.append(
        el(
          'p',
          {},
          'Sending. Each line updates as the provider reports it (checked every 3 seconds).',
        ),
      );
      break;
    case 'paid':
      box.append(
        el('p', {}, el('strong', {}, 'Paid ✓'), ' Every worker leg and the reserve are confirmed.'),
        el(
          'div',
          { class: 'actions' },
          ...run.lines.map((l) =>
            el(
              'a',
              { class: 'button', href: href(`#payslip/${l.worker_id}/${run.period}`) },
              `${workers.find((w) => w.id === l.worker_id)?.name ?? l.worker_id}'s payslip`,
            ),
          ),
        ),
      );
      break;
    case 'failed':
      box.append(
        el('p', { class: 'error-text' }, run.error?.message ?? 'The batch was not sent.'),
        ...again('Retry', 'Uses the same payment references, so it can’t pay twice.'),
      );
      break;
    case 'partially_failed': {
      // CONTRACT v1.2 §8 0r: every worker is paid and only the reserve failed → retry the reserve
      // with the SAME cis- reference (preview gives payoutToken "").
      const workersDone = run.lines.every(
        (l) => l.status === 'confirmed' || l.status === 'finalized',
      );
      if (workersDone && run.reserve.status === 'failed') {
        const held = heldTokens?.runId === run.id ? heldTokens.tokens : null;
        box.append(
          el('p', {}, el('strong', {}, 'Every worker is paid. The CIS reserve transfer failed.')),
          run.error?.message ? el('p', { class: 'error-text' }, run.error.message) : '',
          ...(held
            ? [
                payButton(
                  run,
                  held,
                  workers,
                  `Approve and pay CIS reserve ${money(run.reserve.usdc)} test USDC`,
                ),
              ]
            : again(
                'Retry CIS reserve',
                'Uses the same cis- reference, so the reserve can’t be paid twice. Workers are not paid again.',
              )),
        );
        break;
      }
      const failed = run.lines.filter((l) => l.status === 'failed');
      const refresh = el('button', { type: 'button', class: 'primary' }, 'Refresh');
      refresh.addEventListener('click', () => (busy(refresh, 'Checking…'), route(true)));
      box.append(
        el(
          'ul',
          {},
          ...failed.map((l) =>
            el(
              'li',
              {},
              el('strong', {}, workers.find((w) => w.id === l.worker_id)?.name ?? l.worker_id),
              ': ',
              l.error ?? 'failed',
            ),
          ),
        ),
        el(
          'p',
          {},
          'Retry the failed recipient from the SDP dashboard, then refresh. Do not run the batch again.',
        ),
        refresh,
      );
      break;
    }
    case 'unknown': {
      const check = el('button', { type: 'button', class: 'primary' }, 'Check status');
      check.addEventListener('click', () => (busy(check, 'Checking…'), route(true)));
      box.append(
        el('p', {}, el('strong', {}, "We don't know yet if this went through.")),
        el(
          'p',
          { class: 'aside' },
          'Sending again could pay twice, so there is no retry here. Check the status first.',
        ),
        check,
      );
      break;
    }
  }
  return box;
}

// ---------- #payslip: was I paid right, and can I check it ----------

async function payslipView([workerId, period]) {
  const workers = await get('/workers');
  if (!workerId || !period) {
    const w = el('select', {}, ...options(workers.map((x) => [x.id, x.name])));
    const p = el('input', { value: thisWeek(), autocomplete: 'off' });
    const go = el('button', { type: 'submit', class: 'primary' }, 'Show payslip');
    const form = el(
      'form',
      { class: 'card form-grid', novalidate: '' },
      field(el('span', {}, 'Worker ', el('span', { class: 'mock-tag' }, 'MOCK LOGIN')), w),
      field('Week', p),
      el('div', { class: 'actions' }, go),
    );
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      location.hash = `#payslip/${w.value}/${p.value.trim()}`;
    });
    return el('div', {}, heading('Payslip', 'Was I paid right, and can I check it?'), form);
  }

  const slip = await get(`/payslips/${encodeURIComponent(workerId)}/${encodeURIComponent(period)}`);
  const w = slip.worker;
  const days = el(
    'ul',
    { class: 'rows days' },
    ...slip.days.map((d) =>
      el(
        'li',
        { class: d.status === 'rejected' ? 'is-rejected' : '' },
        el('strong', {}, dayName(d.date)),
        el('span', {}, `${d.time_in}–${d.time_out} · ${hm(d.minutes)}`),
        badge(ENTRY, d.status),
        el('small', {}, `${d.site} · ${d.task}`),
        d.reject_reason ? el('small', {}, 'Not paid: ' + d.reject_reason) : '',
      ),
    ),
  );
  const sums = el(
    'dl',
    { class: 'sums' },
    ...[
      ['Rate', rateText(w)],
      ['Gross', gbp(slip.gross_pence)],
      [`CIS deduction (${slip.cis_pct}%)`, '−' + gbp(slip.cis_pence)],
      ['Net pay', gbp(slip.net_pence)],
      ...(slip.expenses_pence
        ? [['Receipts paid back (no CIS)', '+' + gbp(slip.expenses_pence)]]
        : []),
      ['Sent to your wallet', usdc(slip.usdc)],
    ].map(([t, d]) => el('div', {}, el('dt', {}, t), el('dd', {}, d))),
  );

  const verifyOut = el('div', { class: 'verify-out', 'aria-live': 'polite' });
  const verify = el('button', { type: 'button' }, 'Verify on chain');
  verify.addEventListener('click', async () => {
    busy(verify, 'Checking the chain…');
    try {
      const r = await get(
        `/payslips/${encodeURIComponent(workerId)}/${encodeURIComponent(period)}/verify`,
      );
      const line = (label, res) =>
        el(
          'li',
          {},
          el('strong', {}, label + ': '),
          res.matchesExpected === undefined
            ? // e.g. a leg that is confirmed but not finalized: the kit can't check it yet
              el(
                'span',
                { class: 'status', 'data-progress': 'unknown' },
                'Not finalized yet, check again shortly',
              )
            : res.matchesExpected
              ? el(
                  'span',
                  { class: 'status', 'data-progress': 'done' },
                  'Matches: right wallet, right amount',
                )
              : el('span', { class: 'status', 'data-progress': 'failed' }, 'Does not match'),
          ...(res.rejections ?? []).map((x) => el('small', {}, `${x.code}: ${x.reason}`)),
        );
      verifyOut.replaceChildren(
        el(
          'ul',
          { class: 'rows' },
          line('Your payment', r.worker ?? r),
          ...(r.reserve ? [line('CIS reserve', r.reserve)] : []),
        ),
        MOCK || mockPay
          ? el('p', { class: 'mock-tag' }, 'MOCK result: nothing was read from the chain.')
          : '',
      );
    } catch (e) {
      sayError(e);
    } finally {
      verify.disabled = false;
      verify.textContent = 'Verify on chain';
    }
  });

  const canon = el('pre', { class: 'canonical' }, slip.canonical);
  return el(
    'div',
    {},
    heading(`${w.name}: ${weekNo(period)} payslip`, ''),
    el('p', {}, badge(LEG, slip.status), ' ', scaleLabel()),
    card(el('h2', {}, 'Days'), days),
    slip.expenses?.length
      ? card(
          el('h2', {}, 'Receipts paid back'),
          el(
            'ul',
            { class: 'rows days' },
            ...slip.expenses.map((x) =>
              el(
                'li',
                {},
                el('strong', {}, gbp(x.amount_pence)),
                el('span', {}, x.what),
                el('small', {}, dayName(x.date)),
              ),
            ),
          ),
        )
      : '',
    card(
      el('h2', {}, 'Pay'),
      sums,
      el('p', {}, 'Payment: ', sigLink(slip.signature, slip.explorer)),
      el('p', { class: 'aside mono' }, 'To ' + short(w.wallet)),
      el('div', { class: 'actions' }, verify),
      verifyOut,
    ),
    el(
      'details',
      { class: 'card verify-box', open: '' },
      el('summary', {}, el('h2', {}, 'How to verify the hours')),
      el(
        'ol',
        {},
        el('li', {}, 'Copy the timesheet text below.'),
        el('li', {}, 'Run it through any SHA-256 tool. You should get the hash shown here.'),
        el(
          'li',
          {},
          'Check the CIS reserve payment’s reference with SDP: it is ',
          el('code', { class: 'wrap' }, `cis-${period}-${slip.hash}`),
          ', ending in the same hash.',
        ),
      ),
      el('p', {}, 'Hash: ', el('code', { class: 'wrap' }, slip.hash)),
      el(
        'div',
        { class: 'actions' },
        copyButton(() => slip.canonical, 'Copy timesheet text'),
      ),
      canon,
      el(
        'p',
        {},
        'CIS reserve transaction: ',
        sigLink(slip.reserve_signature, slip.reserve_explorer),
      ),
      // Devnet check (board, 14:00): SDP keeps the reference on its own transfer record and
      // does not write a memo, so we must not claim the hash is on chain.
      el(
        'p',
        { class: 'aside' },
        'Timesheet hash stored with the SDP payment reference, not on chain. The transaction shows who was paid and how much.',
      ),
    ),
  );
}

// ---------- #invoices[/<job_id>]: bill the client in three stages (CONTRACT v1.4) ----------

async function invoicesView([jobId]) {
  const [jobs, sites] = await Promise.all([get('/jobs'), get('/sites')]);
  const siteName = (id) => sites.find((s) => s.id === id)?.name ?? id;
  const root = el(
    'div',
    {},
    heading(
      'Client invoices',
      'Each job is billed in three stages: deposit, middle and final. The final adds every approved receipt on the job.',
    ),
  );
  const job = jobs.find((j) => j.id === jobId) ?? (jobId ? null : jobs[0]);
  if (jobId && !job) say('error', `No job ${jobId}.`);

  if (jobs.length > 1 || (jobs.length && !job))
    root.append(
      card(
        el('h2', {}, 'Jobs'),
        el(
          'ul',
          { class: 'rows' },
          ...jobs.map((j) =>
            el(
              'li',
              { class: j.id === job?.id ? 'is-current' : '' },
              el('strong', {}, j.client),
              el('span', {}, `${siteName(j.site_id)} · contract ${gbp(j.contract_pence)}`),
              el('a', { href: href('#invoices/' + j.id) }, 'Open →'),
            ),
          ),
        ),
      ),
    );
  if (job) root.append(await jobStages(job, siteName));
  root.append(newJobForm(sites));
  return root;
}

async function jobStages(job, siteName) {
  const stages = await get(`/jobs/${encodeURIComponent(job.id)}/invoices`);
  const box = el('div');
  const reload = async () => {
    const fresh = await jobStages(job, siteName);
    box.replaceWith(fresh);
  };

  const issue = async (inv, button) => {
    busy(button, 'Creating the invoice…');
    say();
    try {
      const out = await post(
        `/jobs/${encodeURIComponent(job.id)}/invoices/${encodeURIComponent(inv.label)}`,
        {},
      );
      await reload();
      showLink(out);
    } catch (e) {
      sayError(e);
      button.disabled = false;
      button.textContent = 'Try again';
    }
  };
  // The payer link comes back once, in the issue response, and is never stored (kit rule).
  function showLink(out) {
    const notice = $('notice');
    if (!out.payment_url) {
      say(
        'error',
        `The ${out.label} invoice exists, but its payment link was already shown once and is not kept. If it was lost, wait for it to expire and send it again.`,
      );
      return;
    }
    const mockLink = MOCK || mockPay || !/^https:\/\//.test(out.payment_url);
    say(
      'ok',
      `${out.label[0].toUpperCase() + out.label.slice(1)} invoice created. Send this link to ${job.client} now: it is shown only once.`,
      el(
        'div',
        { class: 'pay-link' },
        mockLink
          ? el('code', { class: 'wrap mock-sig' }, out.payment_url + ' (MOCK, not a real link)')
          : el(
              'a',
              { href: out.payment_url, target: '_blank', rel: 'noopener noreferrer' },
              'Open the payment page ↗',
            ),
        copyButton(() => out.payment_url, 'Copy link'),
      ),
    );
    notice.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  const check = async (inv, button) => {
    busy(button, 'Checking…');
    try {
      const fresh = await get('/invoices/' + encodeURIComponent(inv.id));
      say('ok', `${inv.label}: ${(INVOICE[fresh.status] ?? [fresh.status])[0]}.`);
      await reload();
    } catch (e) {
      sayError(e);
      button.disabled = false;
      button.textContent = 'Check status';
    }
  };

  const total = stages.reduce((t, i) => t + i.amount_pence, 0);
  const cards = stages.map((inv, n) => {
    const prevPaid = n === 0 || stages[n - 1].status === 'paid';
    const actions = el('div', { class: 'actions' });
    if (['draft', 'expired', 'canceled'].includes(inv.status)) {
      const b = el(
        'button',
        { type: 'button', class: 'primary' },
        inv.status === 'draft' ? `Send ${inv.label} invoice` : `Send ${inv.label} again`,
      );
      if (!prevPaid) {
        b.disabled = true;
        actions.append(
          b,
          el('small', { class: 'aside' }, `After the ${stages[n - 1].label} is paid`),
        );
      } else {
        b.addEventListener('click', () => issue(inv, b));
        actions.append(b);
      }
    }
    if (inv.status === 'awaiting_payment' || inv.status === 'unknown') {
      const b = el('button', { type: 'button' }, 'Check status');
      b.addEventListener('click', () => check(inv, b));
      actions.append(b);
    }
    return el(
      'li',
      { class: 'stage', 'data-status': inv.status },
      el('span', { class: 'stage-no' }, `Stage ${inv.stage} of 3`),
      el('strong', {}, `${inv.label[0].toUpperCase() + inv.label.slice(1)} · ${inv.pct}%`),
      el('span', { class: 'stage-amount' }, gbp(inv.amount_pence)),
      inv.expense_ids.length
        ? el(
            'small',
            {},
            `Includes ${inv.expense_ids.length} approved receipt${inv.expense_ids.length > 1 ? 's' : ''}`,
          )
        : '',
      el('small', { class: 'mono' }, usdc(inv.usdc)),
      badge(INVOICE, inv.status),
      inv.expires_at && inv.status === 'awaiting_payment'
        ? el('small', {}, 'Link expires ' + new Date(inv.expires_at).toLocaleString('en-GB'))
        : '',
      inv.signature ? el('div', {}, 'Client paid: ', sigLink(inv.signature)) : '',
      el('small', { class: 'mono aside stage-ref' }, 'Reference ' + inv.reference),
      actions,
    );
  });

  box.append(
    card(
      el('h2', {}, `${job.client}`),
      el(
        'p',
        { class: 'aside' },
        `${siteName(job.site_id)} · contract ${gbp(job.contract_pence)} · split ${job.stages_pct.join(' / ')}%`,
      ),
      el('p', {}, scaleLabel()),
      el('ol', { class: 'rows stages' }, ...cards),
      el(
        'dl',
        { class: 'sums' },
        el('div', {}, el('dt', {}, 'Contract'), el('dd', {}, gbp(job.contract_pence))),
        el(
          'div',
          {},
          el('dt', {}, 'Receipts on the final'),
          el('dd', {}, '+' + gbp(total - job.contract_pence)),
        ),
        el('div', {}, el('dt', {}, 'Billed in total'), el('dd', {}, el('strong', {}, gbp(total)))),
      ),
    ),
  );
  return box;
}

function newJobForm(sites) {
  const site = el('select', { required: '' }, ...options(sites.map((s) => [s.id, s.name])));
  const client = el('input', { placeholder: 'e.g. Kirkstall Homes Ltd', autocomplete: 'off' });
  const price = el('input', {
    inputmode: 'decimal',
    placeholder: 'e.g. 4800',
    autocomplete: 'off',
  });
  const pct = ['30', '40', '30'].map((v) =>
    el('input', {
      type: 'number',
      value: v,
      min: '0',
      max: '100',
      step: '1',
      inputmode: 'numeric',
    }),
  );
  const submit = el('button', { type: 'submit', class: 'primary' }, 'Add job');
  const form = el(
    'form',
    { class: 'card form-grid', novalidate: '' },
    el('h2', {}, 'Add a job'),
    field('Client', client),
    field('Site', site),
    field('Contract price (£)', price),
    el(
      'div',
      { class: 'row-3' },
      field('Deposit %', pct[0]),
      field('Middle %', pct[1]),
      field('Final %', pct[2]),
    ),
    el('div', { class: 'actions' }, submit),
  );
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const pence = penceFrom(price.value);
    const split = pct.map((i) => Number(i.value));
    if (!client.value.trim()) return say('error', 'Who is the client?');
    if (!pence) return say('error', 'Enter the contract price in pounds, e.g. 4800.');
    if (split.some((n) => !Number.isInteger(n) || n < 0) || split.reduce((a, b) => a + b) !== 100)
      return say('error', 'The three stages must be whole percentages that add up to 100.');
    busy(submit, 'Saving…');
    try {
      const job = await post('/jobs', {
        site_id: site.value,
        client: client.value.trim(),
        contract_pence: pence,
        stages_pct: split,
      });
      location.hash = '#invoices/' + job.id;
    } catch (e) {
      sayError(e);
      submit.disabled = false;
      submit.textContent = 'Add job';
    }
  });
  return form;
}

const VIEWS = {
  clock: clockView,
  manager: managerView,
  payrun: payrunView,
  payslip: payslipView,
  invoices: invoicesView,
};
route();
