import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { a, LINK, payoutRows } from '../helpers/fixtures.ts';
import { startApp } from '../helpers/server.ts';

test('payout: readiness, preview, approve, track, repeat, evidence', async () => {
  const app = await startApp();
  try {
    assert.equal((await app.call('GET', '/api/readiness')).json().state, 'ready');
    const preview = await app.post('/api/payouts/preview', {
      reference: 'payroll-001',
      recipients: payoutRows,
    });
    assert.equal(preview.status, 200);
    assert.equal(preview.json().preview.total, '1.000000');
    assert.equal(app.sdp.sends().length, 0, 'preview sends nothing');

    const { token } = preview.json();
    const run = await app.post('/api/ops/execute', { token });
    assert.equal(run.json().status, 'accepted');
    assert.equal(run.json().detail.recipients.length, 3);
    assert.equal((await app.post('/api/ops/execute', { token })).status, 400);

    assert.equal((await app.call('GET', '/api/payouts/payroll-001')).json().providerId, 'batch_1');
    const again = await app.post('/api/payouts/preview', {
      reference: 'payroll-001',
      recipients: payoutRows,
    });
    assert.equal(
      (await app.post('/api/ops/execute', { token: again.json().token })).json().repeated,
      true,
    );
    assert.equal(app.sdp.posts.filter((p) => p.path.endsWith('batches/execute')).length, 1);

    const evidence = (await app.call('GET', '/api/evidence')).json();
    assert.equal(evidence.operations[0].kind, 'payout');
    assert.doesNotMatch(JSON.stringify(evidence), /Bearer|sf_/);
  } finally {
    await app.close();
  }
});

test('invoice and recurring payment: full lifecycle keeps the link and approvals safe', async () => {
  const app = await startApp();
  try {
    const inv = await app.post('/api/invoices/preview', {
      reference: 'inv-001',
      amount: '0.75',
      minutes: 60,
    });
    const made = await app.post('/api/ops/execute', { token: inv.json().token });
    assert.match(made.json().paymentUrl, new RegExp(LINK));
    assert.doesNotMatch((await app.call('GET', '/api/invoices/inv-001')).text, new RegExp(LINK));
    for (const name of await readdir(app.dir))
      assert.doesNotMatch(await readFile(join(app.dir, name), 'utf8'), new RegExp(LINK));

    const sub = await app.post('/api/subscriptions/preview', {
      reference: 'sub-001',
      destination: a,
      amount: '0.10',
      periodHours: 24,
    });
    await app.post('/api/ops/execute', { token: sub.json().token });
    const act = await app.post('/api/subscription-actions/preview', {
      reference: 'sub-001',
      action: 'activate',
    });
    const active = await app.post('/api/ops/execute', { token: act.json().token });
    assert.equal(active.json().detail.scheduleStatus, 'active');
    const cancel = await app.post('/api/subscription-actions/preview', {
      reference: 'sub-001',
      action: 'cancel',
    });
    const done = await app.post('/api/ops/execute', { token: cancel.json().token });
    assert.equal(done.json().detail.scheduleStatus, 'canceled');
    assert.equal(done.json().detail.tokenApproval, 'revoked');
    const intents = (await app.call('GET', '/api/intents'))
      .json()
      .intents.map((i: { reference: string }) => i.reference)
      .sort();
    assert.deepEqual(intents, ['inv-001', 'sub-001']);
  } finally {
    await app.close();
  }
});

test('every page and script a browser loads is served', async () => {
  const app = await startApp();
  try {
    for (const page of [
      '/',
      '/guide/',
      '/sdp/',
      '/pay-sh/',
      '/guide/build/',
      '/guide/quickstart/',
      '/guide/submissions/',
      '/examples/approval-workspace/',
      '/template/payouts/',
      '/template/invoices/',
      '/template/agentic/',
    ]) {
      const html = await app.call('GET', page);
      assert.equal(html.status, 200, page);
      for (const [, asset] of html.text.matchAll(/(?:src|href)="(\/[^"]*\.(?:js|css|png|jpg))"/g))
        assert.equal((await app.call('GET', asset ?? '')).status, 200, `${page} -> ${asset}`);
    }
  } finally {
    await app.close();
  }
});
