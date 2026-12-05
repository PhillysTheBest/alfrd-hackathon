import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
// @ts-expect-error The template is plain browser JavaScript.
import { decimalAmount, decimalUnits } from '../../templates/shared/workflow.js';
// @ts-expect-error The template is plain browser JavaScript.
import { createDemoServer } from '../helpers/demo-server.js';
import { a, payoutRows as rows } from '../helpers/fixtures.ts';
import { startApp } from '../helpers/server.ts';

const dir = new URL('../../templates/', import.meta.url);

type Out = { status: number; body: any };
interface Api {
  get(path: string): Promise<Out>;
  post(path: string, body: unknown): Promise<Out>;
}
const demoApi = (): Api => {
  let n = 0;
  const server = createDemoServer({ newToken: () => `tok-${++n}` });
  return {
    get: async (path) => server.handle('GET', path),
    post: async (path, body) => server.handle('POST', path, body),
  };
};
async function withRealApi<T>(
  work: (api: Api, sdp: Awaited<ReturnType<typeof startApp>>['sdp']) => Promise<T>,
) {
  const app = await startApp();
  const out = (r: { status: number; text: string }): Out => {
    try {
      return { status: r.status, body: JSON.parse(r.text) };
    } catch {
      return { status: r.status, body: null };
    }
  };
  try {
    return await work(
      {
        get: async (path) => out(await app.call('GET', path)),
        post: async (path, body) => out(await app.post(path, body as object)),
      },
      app.sdp,
    );
  } finally {
    await app.close();
  }
}

test('the template helper file is a verbatim copy of the example helpers', () => {
  assert.equal(
    readFileSync(new URL('shared/kit.js', dir), 'utf8'),
    readFileSync(new URL('../../examples/alfrd-kit/public/lib.js', import.meta.url), 'utf8'),
    'run "npm run build:web"',
  );
});

test('demo mode: a payout previews without sending, approves once and repeats safely', async () => {
  const api = demoApi();
  const preview = await api.post('/api/payouts/preview', { reference: 'run1', recipients: rows });
  assert.equal(preview.body.preview.total, '1.000000');
  assert.deepEqual((await api.get('/api/intents')).body.intents, []);
  const first = await api.post('/api/ops/execute', { token: preview.body.token });
  assert.equal(first.body.status, 'accepted');
  const reuse = await api.post('/api/ops/execute', { token: preview.body.token });
  assert.equal(reuse.status, 400);
  const again = await api.post('/api/payouts/preview', { reference: 'run1', recipients: rows });
  assert.equal(again.body.preview.repeat, 'accepted');
  assert.equal(
    (await api.post('/api/ops/execute', { token: again.body.token })).body.repeated,
    true,
  );
  const changed = await api.post('/api/payouts/preview', {
    reference: 'run1',
    recipients: [{ ...rows[0], amount: '0.60' }],
  });
  assert.equal(changed.status, 409);
  const done = await api.get('/api/payouts/run1');
  assert.equal(done.body.detail.batchStatus, 'confirmed');
  const bad = await api.post('/api/payouts/preview', {
    reference: 'run2',
    recipients: [{ ...rows[0], destination: 'nope' }],
  });
  assert.equal(bad.status, 400);
  const float = await api.post('/api/payouts/preview', {
    reference: 'run2',
    recipients: [{ ...rows[0], amount: 0.5 }],
  });
  assert.equal(float.status, 400);
});

test('demo mode: a recipient named "fail" shows a partial failure', async () => {
  const api = demoApi();
  const p = await api.post('/api/payouts/preview', {
    reference: 'run1',
    recipients: [rows[0], { ...rows[1], reference: 'fail-ben' }],
  });
  await api.post('/api/ops/execute', { token: p.body.token });
  const status = (await api.get('/api/payouts/run1')).body;
  assert.equal(status.detail.batchStatus, 'partially_failed');
  assert.deepEqual(
    status.detail.recipients.map((r: any) => r.status),
    ['confirmed', 'failed'],
  );
});

test('demo mode: the invoice link is returned once, schedules honour the reviewed version', async () => {
  const api = demoApi();
  const inv = await api.post('/api/invoices/preview', {
    reference: 'inv-a',
    amount: '0.75',
    minutes: 60,
  });
  const made = await api.post('/api/ops/execute', { token: inv.body.token });
  assert.match(made.body.paymentUrl, /^https:\/\/demo\.invalid\/pay\//);
  const link = made.body.paymentUrl;
  const seen = JSON.stringify([
    (await api.get('/api/invoices/inv-a')).body,
    (await api.get('/api/intents')).body,
  ]);
  assert.equal(seen.includes(link), false);

  const sub = await api.post('/api/subscriptions/preview', {
    reference: 'sub-a',
    destination: a,
    amount: '0.10',
    periodHours: 24,
  });
  await api.post('/api/ops/execute', { token: sub.body.token });
  const stale = await api.post('/api/subscription-actions/preview', {
    reference: 'sub-a',
    action: 'activate',
  });
  const fresh = await api.post('/api/subscription-actions/preview', {
    reference: 'sub-a',
    action: 'activate',
  });
  const activated = await api.post('/api/ops/execute', { token: fresh.body.token });
  assert.equal(activated.body.detail.scheduleStatus, 'active');
  assert.equal((await api.post('/api/ops/execute', { token: stale.body.token })).status, 409);
  const collect = await api.post('/api/subscription-actions/preview', {
    reference: 'sub-a',
    action: 'collect',
  });
  assert.equal(collect.body.preview.ok, true);
  const cancel = await api.post('/api/subscription-actions/preview', {
    reference: 'sub-a',
    action: 'cancel',
  });
  const cancelled = await api.post('/api/ops/execute', { token: cancel.body.token });
  assert.equal(cancelled.body.detail.tokenApproval, 'revoked');
  assert.equal(Object.hasOwn(cancelled.body.detail, 'transfer'), false);
});

test('demo mode: sandbox evidence is always unverified', async () => {
  const api = demoApi();
  await api.post('/api/evidence/import', {
    description: 'Weather call',
    amount: '0.01',
    observedAt: '2026-12-03T10:00:00.000Z',
    verified: true,
  });
  const { imported } = (await api.get('/api/imported-evidence')).body;
  assert.equal(imported[0].verified, false);
  assert.equal(
    (await api.post('/api/evidence/import', { description: '', amount: '1' })).status,
    400,
  );
});

const keys = (value: unknown) => Object.keys(value as object).sort();

test('the demo server answers with the same shapes as the real routes', async () => {
  const demo = demoApi();
  await withRealApi(async (real, sdp) => {
    const body = { reference: 'run1', recipients: rows };
    const [dp, rp] = [
      await demo.post('/api/payouts/preview', body),
      await real.post('/api/payouts/preview', body),
    ];
    assert.deepEqual(keys(dp.body), keys(rp.body));
    assert.deepEqual(keys(dp.body.preview), keys(rp.body.preview));
    assert.equal(sdp.posts.length, 0, 'payout preview is read-only');
    const [de, re] = [
      await demo.post('/api/ops/execute', { token: dp.body.token }),
      await real.post('/api/ops/execute', { token: rp.body.token }),
    ];
    assert.deepEqual(keys(de.body), keys(re.body));
    assert.equal(sdp.executes().length, 1, 'approved payout uses the kit batch endpoint');
    assert.equal(sdp.executes()[0]?.body.recipients.length, rows.length);
    assert.deepEqual(keys(de.body.detail), keys(re.body.detail));
    assert.deepEqual(keys(de.body.detail.recipients[0]), keys(re.body.detail.recipients[0]));
    const [ds, rs] = [await demo.get('/api/payouts/run1'), await real.get('/api/payouts/run1')];
    assert.deepEqual(keys(ds.body), keys(rs.body));
    assert.deepEqual(keys(ds.body.detail), keys(rs.body.detail));

    const inv = { reference: 'inv-a', amount: '0.75', minutes: 60 };
    const [di, ri] = [
      await demo.post('/api/invoices/preview', inv),
      await real.post('/api/invoices/preview', inv),
    ];
    assert.deepEqual(keys(di.body.preview), keys(ri.body.preview));
    assert.equal(sdp.posts.filter((p) => p.path === '/v1/payments/requests').length, 0);
    const [dm, rm_] = [
      await demo.post('/api/ops/execute', { token: di.body.token }),
      await real.post('/api/ops/execute', { token: ri.body.token }),
    ];
    assert.deepEqual(keys(dm.body), keys(rm_.body));
    assert.equal(sdp.posts.filter((p) => p.path === '/v1/payments/requests').length, 1);
    assert.deepEqual(keys(dm.body.detail), keys(rm_.body.detail));
    const [dv, rv] = [await demo.get('/api/invoices/inv-a'), await real.get('/api/invoices/inv-a')];
    assert.deepEqual(keys(dv.body), keys(rv.body));
    assert.deepEqual(keys(dv.body.detail), keys(rv.body.detail));

    const sub = { reference: 'sub-a', destination: a, amount: '0.10', periodHours: 24 };
    const [dsp, rsp] = [
      await demo.post('/api/subscriptions/preview', sub),
      await real.post('/api/subscriptions/preview', sub),
    ];
    assert.deepEqual(keys(dsp.body.preview), keys(rsp.body.preview));
    assert.equal(sdp.posts.filter((p) => p.path === '/v1/payments/recurring-payments').length, 0);
    const [dse, rse] = [
      await demo.post('/api/ops/execute', { token: dsp.body.token }),
      await real.post('/api/ops/execute', { token: rsp.body.token }),
    ];
    assert.deepEqual(keys(dse.body), keys(rse.body));
    assert.equal(sdp.posts.filter((p) => p.path === '/v1/payments/recurring-payments').length, 1);
    assert.deepEqual(keys(dse.body.detail), keys(rse.body.detail));
    const act = { reference: 'sub-a', action: 'activate' };
    const [dap, rap] = [
      await demo.post('/api/subscription-actions/preview', act),
      await real.post('/api/subscription-actions/preview', act),
    ];
    assert.deepEqual(keys(dap.body.preview), keys(rap.body.preview));
    const [dax, rax] = [
      await demo.post('/api/ops/execute', { token: dap.body.token }),
      await real.post('/api/ops/execute', { token: rap.body.token }),
    ];
    assert.deepEqual(keys(dax.body.detail), keys(rax.body.detail));
    assert.equal(sdp.posts.filter((p) => p.path.endsWith('/activate')).length, 1);
    const [dss, rss] = [
      await demo.get('/api/subscriptions/sub-a'),
      await real.get('/api/subscriptions/sub-a'),
    ];
    assert.deepEqual(keys(dss.body.detail), keys(rss.body.detail));

    const ev = { description: 'x', amount: '0.01', observedAt: '2026-12-03T10:00:00.000Z' };
    const beforeEvidence = sdp.posts.length;
    const [dev, rev] = [
      await demo.post('/api/evidence/import', ev),
      await real.post('/api/evidence/import', ev),
    ];
    assert.deepEqual(keys(dev.body.imported), keys(rev.body.imported));
    assert.deepEqual(dev.body.imported, rev.body.imported);
    assert.equal(sdp.posts.length, beforeEvidence, 'evidence import does not call SDP');
    assert.deepEqual(
      keys((await demo.get('/api/readiness')).body),
      keys((await real.get('/api/readiness')).body),
    );
    const listed = keys((await demo.get('/api/intents')).body.intents[0]);
    const real_ = keys((await real.get('/api/intents')).body.intents[0]);
    assert.ok(
      listed.every((k) => real_.includes(k)),
      listed.join(),
    );
  });
});

const tracks = ['payouts', 'invoices', 'agentic'];
const trackFiles = tracks.flatMap((track) => [track + '/app.js', track + '/' + track + '.js']);
const sharedFiles = ['shared/kit.js', 'shared/workflow.js', 'shared/base.css'];
const htmlFiles = tracks.map((track) => track + '/index.html');

test('every route the template calls exists on the real server', async () => {
  const paths = new Set<string>();
  for (const file of [...trackFiles, 'shared/workflow.js', 'shared/kit.js'])
    for (const [, path] of readFileSync(new URL(file, dir), 'utf8').matchAll(
      /['`](\/api\/[^'`$]*)/g,
    ))
      paths.add(path ?? '');
  assert.deepEqual(
    [...paths].sort(),
    [
      '/api/evidence/import',
      '/api/imported-evidence',
      '/api/invoices/',
      '/api/invoices/preview',
      '/api/ops/execute',
      '/api/payouts/',
      '/api/payouts/preview',
      '/api/readiness',
      '/api/seller-receipts',
      '/api/subscription-actions/preview',
      '/api/subscriptions/',
      '/api/subscriptions/preview',
    ].sort(),
  );
  await withRealApi(async (real) => {
    for (const path of paths) {
      const reply = path.endsWith('/')
        ? await real.get(`${path}x`)
        : /(preview|execute|import)$/.test(path)
          ? await real.post(path, {})
          : await real.get(path);
      assert.notEqual(reply.body?.error, 'Not found', path);
    }
  });
});

test('the template holds no secrets, inline code or off-site imports', () => {
  for (const file of [...trackFiles, ...htmlFiles, ...sharedFiles]) {
    const text = readFileSync(new URL(file, dir), 'utf8');
    assert.doesNotMatch(text, /sf_[A-Za-z0-9]{12,}|SDP_API_KEY|Bearer /, file);
    for (const [, from] of text.matchAll(/(?:from|import\()\s*['"]([^'"]+)['"]/g))
      assert.match(from ?? '', /^\.{1,2}\/|^\.\//, `${file} imports ${from}`);
  }
  for (const file of htmlFiles) {
    const html = readFileSync(new URL(file, dir), 'utf8');
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)|<style|\sstyle=|\son[a-z]+=/i);
    assert.match(html, /script-src 'self'; style-src 'self'/);
  }
});

test('the example server serves three standalone templates', async () => {
  const app = await startApp({ client: undefined, wallet: undefined });
  try {
    for (const path of [
      ...tracks.map((track) => '/template/' + track + '/'),
      ...[...trackFiles, ...sharedFiles, ...tracks.map((track) => track + '/styles.css')].map(
        (file) => '/template/' + file,
      ),
    ]) {
      const r = await app.call('GET', path);
      assert.equal(r.status, 200, path);
      assert.match(String(r.headers['content-security-policy']), /script-src 'self'/);
    }
    assert.equal((await app.call('GET', '/template/payouts/README.md')).status, 404);
    assert.equal((await app.call('GET', '/template')).status, 404);
  } finally {
    await app.close();
  }
});

test('payout totals preserve all six decimal places without floating point', () => {
  assert.equal(decimalAmount(decimalUnits('0.10') + decimalUnits('0.20')), '0.300000');
  assert.equal(decimalAmount(decimalUnits('0.000001')), '0.000001');
  for (const input of [0.1, '1e-6', '0.0000001', '-1', '']) {
    assert.equal(decimalUnits(input), null);
  }
});
